/**
 * Pure notification rules (P4-02): audience filtering, per-recipient links and email retry
 * back-off. No database or provider access, so they are unit-tested directly.
 */
import { UserRole } from '@/generated/prisma/enums'
import type { NotificationAudience } from './catalogue'
import type { NotificationLink } from './types'

export const MAX_EMAIL_ATTEMPTS = 5
/** Wait before retry n (n = attempts already made): 5, 10, 20, 40 minutes. */
export const EMAIL_RETRY_BASE_MINUTES = 5

export function isStaffRole(role: UserRole): boolean {
  return role === UserRole.OWNER || role === UserRole.ADMIN
}

export function recipientMatchesAudience(role: UserRole, audience: NotificationAudience): boolean {
  if (audience === 'ANY') return true
  if (audience === 'STAFF') return isStaffRole(role)
  return role === UserRole.USER
}

/** Accept only same-origin absolute paths (no protocol, no `//host`, no backslashes). */
export function isSafeInternalPath(path: string | null | undefined): path is string {
  if (!path) return false
  if (!path.startsWith('/') || path.startsWith('//')) return false
  if (path.includes('\\') || /[\u0000-\u001f]/.test(path)) return false
  return !/^\/[a-z][a-z0-9+.-]*:/i.test(path)
}

/** The authenticated destination for one recipient, or null. */
export function resolveRecipientLink(
  link: NotificationLink | undefined,
  recipient: { id: string; role: UserRole },
): string | null {
  if (!link) return null
  let path: string | undefined
  if (recipient.role === UserRole.USER && link.member !== undefined) {
    const sub = link.member.replace(/^\/+/, '')
    path = `/dashboard/${encodeURIComponent(recipient.id)}${sub ? `/${sub}` : ''}`
  } else if (isStaffRole(recipient.role) && link.staff !== undefined) {
    path = link.staff
  } else if (link.account !== undefined) {
    path = link.account
  }
  return isSafeInternalPath(path) ? path : null
}

/** Whether a failed email may be attempted again at `now`. */
export function isEmailRetryDue(
  row: { attemptCount: number; lastAttemptAt: Date | null; retryable: boolean },
  now: Date,
): boolean {
  if (!row.retryable || row.attemptCount >= MAX_EMAIL_ATTEMPTS) return false
  if (!row.lastAttemptAt || row.attemptCount === 0) return true
  const waitMs = EMAIL_RETRY_BASE_MINUTES * 60_000 * 2 ** Math.max(0, row.attemptCount - 1)
  return now.getTime() - row.lastAttemptAt.getTime() >= waitMs
}
