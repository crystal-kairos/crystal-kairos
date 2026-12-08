import { randomInt } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { hashSha256 } from '@/lib/authz/crypto'

/**
 * Fixed-window rate limiter for public, unauthenticated endpoints (UF-02).
 *
 * Counters live in the `rate_limit_counters` table so that limits hold across server instances
 * (an in-memory counter would reset on every serverless cold start). Identifiers (IP addresses,
 * emails) are stored only as SHA-256 hashes. Each call is one atomic upsert, so concurrent requests
 * cannot both slip under the limit.
 *
 * Old rows are deleted opportunistically (about 1 call in 50 removes rows idle for a day); the
 * table holds at most one row per scope and identifier.
 */

export interface RateLimitRule {
  /** Short name of what is limited, e.g. `registration-resolve:ip`. */
  scope: string
  /** Maximum number of calls per window. */
  limit: number
  windowSeconds: number
}

export interface RateLimitResult {
  allowed: boolean
  count: number
  /** Seconds until the current window ends (0 when allowed). */
  retryAfterSeconds: number
}

const STALE_ROW_MS = 24 * 60 * 60 * 1000

type RawClient = Pick<typeof prisma, '$queryRaw' | 'rateLimitCounter'>

export function rateLimitKey(scope: string, identifier: string): string {
  return `${scope}:${hashSha256(identifier.trim().toLowerCase())}`
}

/** Counts one call against `rule` for `identifier` and says whether it is within the limit. */
export async function consumeRateLimit(
  rule: RateLimitRule,
  identifier: string,
  options: { now?: Date; db?: RawClient } = {},
): Promise<RateLimitResult> {
  const db = options.db ?? prisma
  const now = options.now ?? new Date()
  const windowMs = rule.windowSeconds * 1000
  const expiredBefore = new Date(now.getTime() - windowMs)
  const key = rateLimitKey(rule.scope, identifier)

  const rows = await db.$queryRaw<Array<{ count: number; windowStart: Date }>>`
    INSERT INTO "rate_limit_counters" ("key", "windowStart", "count", "updatedAt")
    VALUES (${key}, ${now}, 1, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_limit_counters"."windowStart" <= ${expiredBefore}
                     THEN 1 ELSE "rate_limit_counters"."count" + 1 END,
      "windowStart" = CASE WHEN "rate_limit_counters"."windowStart" <= ${expiredBefore}
                           THEN EXCLUDED."windowStart" ELSE "rate_limit_counters"."windowStart" END,
      "updatedAt" = EXCLUDED."updatedAt"
    RETURNING "count", "windowStart"
  `

  if (randomInt(50) === 0) {
    await db.rateLimitCounter
      .deleteMany({ where: { updatedAt: { lt: new Date(now.getTime() - STALE_ROW_MS) } } })
      .catch(() => undefined)
  }

  const row = rows[0]
  const count = Number(row?.count ?? 1)
  const windowStart = row?.windowStart ? new Date(row.windowStart) : now
  const allowed = count <= rule.limit
  const retryAfterSeconds = allowed
    ? 0
    : Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000))

  return { allowed, count, retryAfterSeconds }
}
