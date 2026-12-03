import { createHash, timingSafeEqual } from 'node:crypto'

export type CronAuthResult = 'OK' | 'MISSING' | 'INVALID' | 'NOT_CONFIGURED'

/** Minimum secret length accepted from the environment (a long random value, P4-04). */
export const MIN_CRON_SECRET_LENGTH = 32

/**
 * Checks `Authorization: Bearer <CRON_SECRET>` in constant time (both sides are hashed first, so
 * neither the length nor the content leaks through timing). A missing or short server secret
 * refuses every request.
 */
export function checkCronAuthorization(header: string | null, secret: string | undefined): CronAuthResult {
  if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return 'NOT_CONFIGURED'
  const match = header?.match(/^Bearer\s+(.+)$/i)
  if (!match) return 'MISSING'
  const given = createHash('sha256').update(match[1].trim()).digest()
  const expected = createHash('sha256').update(secret).digest()
  return timingSafeEqual(given, expected) ? 'OK' : 'INVALID'
}
