/**
 * OQ-42 / F-01: who may do what to another user's account from the staff screens.
 * Pure rules (unit-tested); the service re-checks them inside its transaction.
 *
 * - Nobody acts on their own account here (they use their own Security page).
 * - Staff accounts (ADMIN / OWNER) are handled by the OWNER only; an OWNER account is never
 *   deactivated from these screens.
 * - Member accounts: staff with MEMBERS_APPROVE (or the OWNER) reset MFA, unlock, deactivate and
 *   reactivate. Signing someone out everywhere is an OWNER action for every account.
 */
import { AdminPermission, UserRole } from '@/generated/prisma/enums'

export const ACCOUNT_SECURITY_OPERATIONS = [
  'RESET_MFA',
  'UNLOCK',
  'SIGN_OUT_EVERYWHERE',
  'DEACTIVATE',
  'REACTIVATE',
] as const
export type AccountSecurityOperation = (typeof ACCOUNT_SECURITY_OPERATIONS)[number]

export const MIN_ACCOUNT_ACTION_REASON_LENGTH = 10
export const MAX_ACCOUNT_ACTION_REASON_LENGTH = 500

export interface AccountSecurityActor {
  id: string
  role: UserRole | string
  permissions: readonly AdminPermission[]
}

export interface AccountSecurityTarget {
  id: string
  role: UserRole | string
  isActive: boolean
  mfaEnabled: boolean
  lockedUntil: Date | null
  activeSessionCount: number
}

export type OperationCheck = { allowed: true } | { allowed: false; code: string; reason: string }

export function isStaffRole(role: UserRole | string): boolean {
  return role === UserRole.OWNER || role === UserRole.ADMIN
}

export function isAccountLocked(lockedUntil: Date | null, now: Date): boolean {
  return Boolean(lockedUntil && lockedUntil.getTime() > now.getTime())
}

/** Whether the actor's role/permissions cover the operation for this kind of account (ignores state). */
export function hasAccountSecurityAuthority(
  actor: AccountSecurityActor,
  target: Pick<AccountSecurityTarget, 'id' | 'role'>,
  operation: AccountSecurityOperation,
): OperationCheck {
  if (actor.id === target.id) {
    return {
      allowed: false,
      code: 'SELF_ACTION_FORBIDDEN',
      reason: 'Use your own Security page for your account.',
    }
  }
  const isOwner = actor.role === UserRole.OWNER
  if (isStaffRole(target.role) || operation === 'SIGN_OUT_EVERYWHERE') {
    return isOwner
      ? { allowed: true }
      : {
          allowed: false,
          code: 'FORBIDDEN',
          reason: isStaffRole(target.role)
            ? 'Only the owner can change staff accounts.'
            : 'Only the owner can sign another user out everywhere.',
        }
  }
  if (target.role !== UserRole.USER) {
    return { allowed: false, code: 'FORBIDDEN', reason: 'Unknown account type.' }
  }
  if (isOwner || (actor.role === UserRole.ADMIN && actor.permissions.includes(AdminPermission.MEMBERS_APPROVE))) {
    return { allowed: true }
  }
  return {
    allowed: false,
    code: 'FORBIDDEN',
    reason: 'You need the "approve members" permission to change member accounts.',
  }
}

/** Authority plus the account's current state. */
export function checkAccountSecurityOperation(
  actor: AccountSecurityActor,
  target: AccountSecurityTarget,
  operation: AccountSecurityOperation,
  now: Date,
): OperationCheck {
  const authority = hasAccountSecurityAuthority(actor, target, operation)
  if (!authority.allowed) return authority

  switch (operation) {
    case 'RESET_MFA':
      return target.mfaEnabled
        ? { allowed: true }
        : { allowed: false, code: 'MFA_NOT_ENABLED', reason: 'Two-step verification is not turned on.' }
    case 'UNLOCK':
      return isAccountLocked(target.lockedUntil, now)
        ? { allowed: true }
        : { allowed: false, code: 'NOT_LOCKED', reason: 'The account is not locked.' }
    case 'SIGN_OUT_EVERYWHERE':
      return target.activeSessionCount > 0
        ? { allowed: true }
        : { allowed: false, code: 'NO_ACTIVE_SESSIONS', reason: 'The user is not signed in anywhere.' }
    case 'DEACTIVATE':
      if (target.role === UserRole.OWNER) {
        return { allowed: false, code: 'OWNER_ACCOUNT_PROTECTED', reason: 'The owner account cannot be deactivated.' }
      }
      return target.isActive
        ? { allowed: true }
        : { allowed: false, code: 'ALREADY_DEACTIVATED', reason: 'The account is already deactivated.' }
    case 'REACTIVATE':
      return target.isActive
        ? { allowed: false, code: 'ALREADY_ACTIVE', reason: 'The account is already active.' }
        : { allowed: true }
  }
}

export function checkAllAccountSecurityOperations(
  actor: AccountSecurityActor,
  target: AccountSecurityTarget,
  now: Date,
): Record<AccountSecurityOperation, OperationCheck> {
  return Object.fromEntries(
    ACCOUNT_SECURITY_OPERATIONS.map((op) => [op, checkAccountSecurityOperation(actor, target, op, now)]),
  ) as Record<AccountSecurityOperation, OperationCheck>
}

export type ReasonValidation = { ok: true; reason: string } | { ok: false; error: string }

export function validateAccountActionReason(raw: string | null | undefined): ReasonValidation {
  const reason = (raw ?? '').trim()
  if (reason.length < MIN_ACCOUNT_ACTION_REASON_LENGTH) {
    return { ok: false, error: `Give a reason of at least ${MIN_ACCOUNT_ACTION_REASON_LENGTH} characters.` }
  }
  if (reason.length > MAX_ACCOUNT_ACTION_REASON_LENGTH) {
    return { ok: false, error: `The reason must be ${MAX_ACCOUNT_ACTION_REASON_LENGTH} characters or fewer.` }
  }
  return { ok: true, reason }
}

export const ACCOUNT_SECURITY_LABELS: Record<
  AccountSecurityOperation,
  { button: string; title: string; description: string; done: string; destructive: boolean }
> = {
  RESET_MFA: {
    button: 'Reset two-step verification',
    title: 'Reset two-step verification',
    description:
      'Removes the authenticator app and backup codes, forgets trusted devices and signs the user out. They set up two-step verification again at their next sign-in. Do this only after checking who is asking (for example, a lost phone).',
    done: 'Two-step verification was reset and the user was signed out.',
    destructive: false,
  },
  UNLOCK: {
    button: 'Unlock account',
    title: 'Unlock the account',
    description:
      'Lifts the sign-in lock set after repeated wrong passwords. Unlock only when you know the failed attempts were the account holder.',
    done: 'The account was unlocked.',
    destructive: false,
  },
  SIGN_OUT_EVERYWHERE: {
    button: 'Sign out everywhere',
    title: 'Sign the user out everywhere',
    description:
      'Ends every session of this user on every device and forgets their trusted devices. Use it when an account may be in someone else’s hands.',
    done: 'The user was signed out everywhere.',
    destructive: true,
  },
  DEACTIVATE: {
    button: 'Deactivate account',
    title: 'Deactivate the account',
    description:
      'The user can no longer sign in and every session ends. Records and balances are kept. For a member who died or left, open a settlement case instead.',
    done: 'The account was deactivated.',
    destructive: true,
  },
  REACTIVATE: {
    button: 'Reactivate account',
    title: 'Reactivate the account',
    description: 'The user can sign in again.',
    done: 'The account was reactivated.',
    destructive: false,
  },
}
