/**
 * Audit action classification (UF-03). Pure and client-safe.
 *
 * Classifies every audit action code into one of three buckets:
 *  - READ: read-only inspections and exports that do not change data
 *  - AUTH: sign-in, MFA / step-up challenges, sign-out and authentication security events
 *  - MUTATION: everything else (the default, so newly added action codes are safe and
 *    automatically included in "Changes data" views such as the admin dashboard in UF-06)
 *
 * `READ_AUDIT_ACTIONS` and `AUTH_AUDIT_ACTIONS` are the single source of truth so
 * `classifyAuditAction()` and server-side Prisma `{ in | notIn }` filters agree exactly.
 */

export type AuditActionClass = 'READ' | 'MUTATION' | 'AUTH'
export type AuditClassificationFilter = 'ALL' | AuditActionClass

export const READ_AUDIT_ACTIONS = [
  'SETTLEMENT.DOCUMENT_VIEWED',
  'RECONCILIATION.EXPORTED',
  'SECURITY.STAFF_MEMBER_BANK_VIEWED',
  'SECURITY.STAFF_MEMBER_NOK_VIEWED',
  // Planned export audit code (UF-07)
  'MEMBERS.EXPORTED',
] as const

export const AUTH_AUDIT_ACTIONS = [
  'AUTH.SIGN_IN_SUCCESS',
  'AUTH.SIGN_IN_FAILURE',
  'AUTH.SIGN_OUT',
  'AUTH.LOCKOUT',
  'AUTH.MFA_ENROLLED',
  'AUTH.MFA_RESET',
  'AUTH.MFA_CHALLENGE_PASSED',
  'AUTH.MFA_CHALLENGE_FAILED',
  // Planned trusted-device audit codes (UF-04)
  'AUTH.MFA_SKIPPED_TRUSTED_DEVICE',
  'AUTH.TRUSTED_DEVICE_ADDED',
  'AUTH.TRUSTED_DEVICE_REVOKED',
  'AUTH.SESSION_REVOKED',
  'AUTH.PASSWORD_SET',
  'AUTH.PASSWORD_RESET',
  'AUTH.STEP_UP_CONFIRMED',
  'AUTH.STEP_UP_FAILED',
] as const

export const NON_MUTATION_AUDIT_ACTIONS = [
  ...READ_AUDIT_ACTIONS,
  ...AUTH_AUDIT_ACTIONS,
] as const

const READ_ACTION_SET: ReadonlySet<string> = new Set(READ_AUDIT_ACTIONS)
const AUTH_ACTION_SET: ReadonlySet<string> = new Set(AUTH_AUDIT_ACTIONS)

/**
 * Classifies an audit action string into `'READ' | 'MUTATION' | 'AUTH'`.
 * Defaults to `'MUTATION'` for any unknown or future action code.
 */
export function classifyAuditAction(action: string): AuditActionClass {
  if (READ_ACTION_SET.has(action)) return 'READ'
  if (AUTH_ACTION_SET.has(action)) return 'AUTH'
  return 'MUTATION'
}

/**
 * Translates a classification into a Prisma `StringFilter` (`{ in }` or `{ notIn }`)
 * for `AuditEvent.action`. Exported for both `queryAuditEvents` (UF-03) and the
 * admin dashboard "recent actions that changed data" query (UF-06).
 */
export function getAuditActionFilterForClass(
  classification: AuditActionClass,
): { in: string[] } | { notIn: string[] } {
  if (classification === 'READ') {
    return { in: [...READ_AUDIT_ACTIONS] }
  }
  if (classification === 'AUTH') {
    return { in: [...AUTH_AUDIT_ACTIONS] }
  }
  return { notIn: [...NON_MUTATION_AUDIT_ACTIONS] }
}

/**
 * Normalises a URL or client filter value into `'ALL' | 'READ' | 'MUTATION' | 'AUTH'`.
 */
export function parseAuditClassificationFilter(value: unknown): AuditClassificationFilter {
  if (value === 'READ' || value === 'MUTATION' || value === 'AUTH') {
    return value
  }
  return 'ALL'
}

export const AUDIT_CLASSIFICATION_LABELS: Record<AuditActionClass, string> = {
  MUTATION: 'Changes data',
  READ: 'Read-only',
  AUTH: 'Sign-in & security',
}

export const AUDIT_CLASSIFICATION_OPTIONS: ReadonlyArray<{
  value: AuditClassificationFilter
  label: string
}> = [
  { value: 'ALL', label: 'All' },
  { value: 'MUTATION', label: 'Changes data' },
  { value: 'READ', label: 'Read-only' },
  { value: 'AUTH', label: 'Sign-in & security' },
]
