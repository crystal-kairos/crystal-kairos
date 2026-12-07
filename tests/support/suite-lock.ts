/**
 * Cross-file mutex for integration suites that share one piece of global database state and
 * therefore cannot run at the same time as each other (vitest runs test files in parallel).
 *
 * Example: there is at most one open `PolicyUpdateDraft` in the whole database, and every rate
 * change appends to it. `rate-policies.test.ts` (P2-05) and `policy-notices.test.ts` (P4-07) both
 * create, inspect, discard and delete that draft, so they take the `policy-update-drafts` lock.
 *
 * The lock is a PostgreSQL session-level advisory lock held on a dedicated single-connection
 * client, so it stays held for the whole suite and is released when the suite ends (or its
 * connection closes).
 */
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma/client'

export interface SuiteLock {
  release: () => Promise<void>
}

export async function acquireSuiteLock(name: string): Promise<SuiteLock> {
  const connectionString = process.env.DATABASE_URL || ''
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1 }) })
  const key = `test-suite-lock:${name}`
  await client.$executeRaw`SELECT pg_advisory_lock(hashtext(${key}))`
  return {
    release: async () => {
      try {
        await client.$executeRaw`SELECT pg_advisory_unlock(hashtext(${key}))`
      } finally {
        await client.$disconnect()
      }
    },
  }
}
