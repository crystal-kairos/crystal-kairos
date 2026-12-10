import { describe, expect, it } from 'vitest'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import {
  ACCOUNT_SECURITY_OPERATIONS,
  checkAccountSecurityOperation,
  checkAllAccountSecurityOperations,
  hasAccountSecurityAuthority,
  validateAccountActionReason,
  type AccountSecurityTarget,
} from '@/lib/domain/account-security'

const now = new Date('2026-12-10T10:00:00Z')
const owner = { id: 'owner', role: UserRole.OWNER, permissions: [] }
const approver = { id: 'admin-a', role: UserRole.ADMIN, permissions: [AdminPermission.MEMBERS_APPROVE] }
const plainAdmin = { id: 'admin-b', role: UserRole.ADMIN, permissions: [AdminPermission.MEMBERS_READ] }

const member = (over: Partial<AccountSecurityTarget> = {}): AccountSecurityTarget => ({
  id: 'member',
  role: UserRole.USER,
  isActive: true,
  mfaEnabled: true,
  lockedUntil: new Date(now.getTime() + 60_000),
  activeSessionCount: 2,
  ...over,
})
const staff = (over: Partial<AccountSecurityTarget> = {}) => member({ id: 'admin-c', role: UserRole.ADMIN, ...over })

describe('OQ-42 account-security rules', () => {
  it('nobody acts on their own account', () => {
    for (const op of ACCOUNT_SECURITY_OPERATIONS) {
      const check = hasAccountSecurityAuthority(owner, { id: 'owner', role: UserRole.OWNER }, op)
      expect(check).toMatchObject({ allowed: false, code: 'SELF_ACTION_FORBIDDEN' })
    }
  })

  it('members: MEMBERS_APPROVE or the owner; sign out everywhere is owner-only', () => {
    const t = member()
    for (const op of ['RESET_MFA', 'UNLOCK', 'DEACTIVATE'] as const) {
      expect(checkAccountSecurityOperation(approver, t, op, now).allowed).toBe(true)
      expect(checkAccountSecurityOperation(owner, t, op, now).allowed).toBe(true)
      expect(checkAccountSecurityOperation(plainAdmin, t, op, now)).toMatchObject({ allowed: false, code: 'FORBIDDEN' })
    }
    expect(checkAccountSecurityOperation(approver, t, 'SIGN_OUT_EVERYWHERE', now)).toMatchObject({
      allowed: false,
      code: 'FORBIDDEN',
    })
    expect(checkAccountSecurityOperation(owner, t, 'SIGN_OUT_EVERYWHERE', now).allowed).toBe(true)
  })

  it('staff accounts: owner only; the owner account is never deactivated', () => {
    for (const op of ACCOUNT_SECURITY_OPERATIONS) {
      expect(hasAccountSecurityAuthority(approver, staff(), op)).toMatchObject({ allowed: false, code: 'FORBIDDEN' })
      expect(hasAccountSecurityAuthority(owner, staff(), op).allowed).toBe(true)
    }
    expect(
      checkAccountSecurityOperation(owner, staff({ id: 'owner-2', role: UserRole.OWNER }), 'DEACTIVATE', now),
    ).toMatchObject({ allowed: false, code: 'OWNER_ACCOUNT_PROTECTED' })
  })

  it('offers only what the current state allows', () => {
    const quiet = member({ mfaEnabled: false, lockedUntil: new Date(now.getTime() - 1), activeSessionCount: 0 })
    const checks = checkAllAccountSecurityOperations(owner, quiet, now)
    expect(checks.RESET_MFA).toMatchObject({ allowed: false, code: 'MFA_NOT_ENABLED' })
    expect(checks.UNLOCK).toMatchObject({ allowed: false, code: 'NOT_LOCKED' })
    expect(checks.SIGN_OUT_EVERYWHERE).toMatchObject({ allowed: false, code: 'NO_ACTIVE_SESSIONS' })
    expect(checks.DEACTIVATE.allowed).toBe(true)
    expect(checks.REACTIVATE).toMatchObject({ allowed: false, code: 'ALREADY_ACTIVE' })

    const inactive = checkAllAccountSecurityOperations(owner, member({ isActive: false }), now)
    expect(inactive.DEACTIVATE).toMatchObject({ allowed: false, code: 'ALREADY_DEACTIVATED' })
    expect(inactive.REACTIVATE.allowed).toBe(true)
  })

  it('needs a written reason of 10–500 characters', () => {
    expect(validateAccountActionReason('short').ok).toBe(false)
    expect(validateAccountActionReason('   lost phone   ')).toEqual({ ok: true, reason: 'lost phone' })
    expect(validateAccountActionReason('x'.repeat(501)).ok).toBe(false)
    expect(validateAccountActionReason(null).ok).toBe(false)
  })
})
