import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { AdminPermission, MembershipStatus, NotificationEventType, UserRole } from '@/generated/prisma/enums'

const mockSessionHolder = {
  session: null as { user: { id: string; role: UserRole; email: string; sid?: string } } | null,
}

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('@/models/members/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/models/members/actions')>()
  return {
    ...actual,
    getSessionHelper: vi.fn(async () => mockSessionHolder.session),
  }
})

import { prisma } from '@/lib/prisma'
import { encryptMfaSecret } from '@/lib/authz/crypto'
import { generateTotpSecret } from '@/lib/authz/mfa'
import { AuditAction } from '@/lib/services/audit.service'
import {
  getAccountSecurityStatusAction,
  getStaffAccountForOwnerAction,
  performAccountSecurityAction,
} from '@/models/auth/accountSecurityActions'
import { deactivateUserAction } from '@/models/members/actions'

const TEST_32_BYTE_KEY = Buffer.alloc(32, 7).toString('base64')
const REASON = 'Member phoned from the registered number'

describe('OQ-42 / F-01: account-security controls', () => {
  const stamp = Date.now()
  const prefix = `test-acctsec-${stamp}`
  const secret = generateTotpSecret()
  let ownerId: string
  let approverId: string
  let readerId: string
  let otherAdminId: string
  let memberId: string

  const newSession = (userId: string, opts: { stepUp?: boolean } = {}) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        mfaVerifiedAt: new Date(),
        stepUpAt: opts.stepUp ? new Date() : null,
      },
    })

  const ownerSessionIds: string[] = []
  const signInAs = async (id: string, role: UserRole, opts: { stepUp?: boolean } = {}) => {
    const s = await newSession(id, opts)
    if (id === ownerId) ownerSessionIds.push(s.id)
    const { sessionVersion } = await prisma.user.findUniqueOrThrow({ where: { id }, select: { sessionVersion: true } })
    mockSessionHolder.session = { user: { id, role, email: `${id}@x`, sid: s.id, sessionVersion } as never }
    return s
  }

  const staffUser = (name: string, role: UserRole) =>
    prisma.user.create({
      data: {
        email: `${prefix}-${name}@test.com`,
        name: `AcctSec ${name}`,
        role,
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(secret),
      },
    })

  beforeEach(() => {
    process.env.MFA_ENCRYPTION_KEY = TEST_32_BYTE_KEY
    delete process.env.MOCK_SESSION_USER
  })

  afterAll(async () => {
    const users = await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })
    const ids = users.map((u) => u.id)
    await prisma.notification.deleteMany({ where: { recipientId: { in: ids } } })
    await prisma.auditEvent.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { affectedUserId: { in: ids } }] } })
    await prisma.trustedDevice.deleteMany({ where: { userId: { in: ids } } })
    await prisma.userSession.deleteMany({ where: { userId: { in: ids } } })
    await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: ids } } })
    await prisma.membership.deleteMany({ where: { userId: { in: ids } } })
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { deactivatedById: null } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    await prisma.userSession.deleteMany({ where: { id: { in: ownerSessionIds } } })
  })

  it('0. setup', async () => {
    process.env.MFA_ENCRYPTION_KEY = TEST_32_BYTE_KEY
    // The single seeded OWNER (CLAUDE.md "Local setup"); a second OWNER would break the
    // whole-database "one OWNER" invariant in suites running at the same time.
    const owner = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER, isActive: true } })
    ownerId = owner.id
    approverId = (await staffUser('approver', UserRole.ADMIN)).id
    readerId = (await staffUser('reader', UserRole.ADMIN)).id
    otherAdminId = (await staffUser('other', UserRole.ADMIN)).id
    await prisma.adminPermissionGrant.createMany({
      data: [
        { adminUserId: approverId, permission: AdminPermission.MEMBERS_APPROVE, grantedById: ownerId },
        { adminUserId: readerId, permission: AdminPermission.MEMBERS_READ, grantedById: ownerId },
        { adminUserId: otherAdminId, permission: AdminPermission.MEMBERS_READ, grantedById: ownerId },
      ],
    })
    const member = await prisma.user.create({
      data: {
        email: `${prefix}-member@test.com`,
        name: 'AcctSec Member',
        role: UserRole.USER,
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(secret),
        lockedUntil: new Date(Date.now() + 15 * 60 * 1000),
        lockoutCount: 2,
        membership: { create: { status: MembershipStatus.APPROVED, membershipNumber: `ACS-${stamp}` } },
      },
    })
    memberId = member.id
    await newSession(memberId)
    await newSession(memberId)
  })

  it('1. status: the approver sees member actions (no sign-out); a reader sees no panel', async () => {
    await signInAs(approverId, UserRole.ADMIN)
    const res = await getAccountSecurityStatusAction(memberId)
    expect(res.success).toBe(true)
    const status = res.success ? res.data : null
    expect(status?.isLocked).toBe(true)
    expect(status?.activeSessionCount).toBe(2)
    expect(status?.checks.UNLOCK.allowed).toBe(true)
    expect(status?.checks.RESET_MFA.allowed).toBe(true)
    expect(status?.checks.SIGN_OUT_EVERYWHERE.allowed).toBe(false)

    await signInAs(readerId, UserRole.ADMIN)
    const reader = await getAccountSecurityStatusAction(memberId)
    expect(reader.success && reader.data).toBeNull()

    // Staff accounts are not shown to an admin, even with MEMBERS_APPROVE.
    await signInAs(approverId, UserRole.ADMIN)
    const onStaff = await getAccountSecurityStatusAction(otherAdminId)
    expect(onStaff.success && onStaff.data).toBeNull()
  })

  it('2. refusals: no permission, staff target, sign-out by an admin, self — before any step-up', async () => {
    await signInAs(readerId, UserRole.ADMIN)
    const reader = await performAccountSecurityAction({ userId: memberId, operation: 'UNLOCK', reason: REASON })
    expect(reader).toMatchObject({ success: false, code: 'FORBIDDEN' })

    await signInAs(approverId, UserRole.ADMIN)
    for (const [userId, operation] of [
      [otherAdminId, 'DEACTIVATE'],
      [memberId, 'SIGN_OUT_EVERYWHERE'],
      [approverId, 'RESET_MFA'],
    ] as const) {
      const res = await performAccountSecurityAction({ userId, operation, reason: REASON })
      expect(res).toMatchObject({ success: false, code: 'FORBIDDEN' })
    }
  })

  it('3. step-up and a written reason are required', async () => {
    await signInAs(approverId, UserRole.ADMIN)
    const noStepUp = await performAccountSecurityAction({ userId: memberId, operation: 'UNLOCK', reason: REASON })
    expect(noStepUp).toMatchObject({ success: false, code: 'STEP_UP_REQUIRED' })

    await signInAs(approverId, UserRole.ADMIN, { stepUp: true })
    const noReason = await performAccountSecurityAction({ userId: memberId, operation: 'UNLOCK', reason: ' short ' })
    expect(noReason.success).toBe(false)
    expect(noReason.success ? null : noReason.fieldErrors?.reason?.[0]).toMatch(/at least 10/)
    const still = await prisma.user.findUniqueOrThrow({ where: { id: memberId } })
    expect(still.lockedUntil).not.toBeNull()
  })

  it('4. unlock, then reset MFA, with reason in the audit and no email address', async () => {
    await signInAs(approverId, UserRole.ADMIN, { stepUp: true })
    const unlock = await performAccountSecurityAction({ userId: memberId, operation: 'UNLOCK', reason: REASON })
    expect(unlock.success).toBe(true)
    let user = await prisma.user.findUniqueOrThrow({ where: { id: memberId } })
    expect(user.lockedUntil).toBeNull()
    expect(user.lockoutCount).toBe(0)

    // Unlocking twice is refused (state re-checked on the server).
    const again = await performAccountSecurityAction({ userId: memberId, operation: 'UNLOCK', reason: REASON })
    expect(again).toMatchObject({ success: false, code: 'CONFLICT' })

    const reset = await performAccountSecurityAction({ userId: memberId, operation: 'RESET_MFA', reason: REASON })
    expect(reset).toMatchObject({ success: true, data: { sessionsEnded: 2 } })
    user = await prisma.user.findUniqueOrThrow({ where: { id: memberId } })
    expect(user.mfaEnabled).toBe(false)
    expect(user.mfaSecret).toBeNull()
    expect(user.sessionVersion).toBeGreaterThan(0)
    expect(await prisma.userSession.count({ where: { userId: memberId, revokedAt: null } })).toBe(0)

    const events = await prisma.auditEvent.findMany({
      where: {
        affectedUserId: memberId,
        action: { in: [AuditAction.AUTH_ACCOUNT_UNLOCKED, AuditAction.AUTH_MFA_RESET] },
      },
    })
    expect(events.map((e) => e.action).sort()).toEqual([AuditAction.AUTH_ACCOUNT_UNLOCKED, AuditAction.AUTH_MFA_RESET])
    for (const e of events) {
      expect(e.actorId).toBe(approverId)
      expect(e.metadata).toMatchObject({ reason: REASON, targetRole: 'USER' })
      expect(JSON.stringify(e.metadata)).not.toContain('@')
    }
  })

  it('5. deactivate and reactivate a member', async () => {
    await signInAs(approverId, UserRole.ADMIN, { stepUp: true })
    const off = await performAccountSecurityAction({ userId: memberId, operation: 'DEACTIVATE', reason: REASON })
    expect(off.success).toBe(true)
    let user = await prisma.user.findUniqueOrThrow({ where: { id: memberId } })
    expect(user.isActive).toBe(false)
    expect(user.deactivatedById).toBe(approverId)
    expect(user.deactivationReason).toBe('ADMIN_ACTION')

    const on = await performAccountSecurityAction({ userId: memberId, operation: 'REACTIVATE', reason: REASON })
    expect(on.success).toBe(true)
    user = await prisma.user.findUniqueOrThrow({ where: { id: memberId } })
    expect(user.isActive).toBe(true)
    const audit = await prisma.auditEvent.findFirst({
      where: { affectedUserId: memberId, action: AuditAction.MEMBER_REACTIVATED },
    })
    expect(audit?.actorId).toBe(approverId)
  })

  it('6. owner: sign a staff member out everywhere, deactivate them; the staff page refuses admins', async () => {
    await newSession(otherAdminId)
    await signInAs(ownerId, UserRole.OWNER, { stepUp: true })
    const page = await getStaffAccountForOwnerAction(otherAdminId)
    expect(page.success && page.data.status?.checks.SIGN_OUT_EVERYWHERE.allowed).toBe(true)

    const out = await performAccountSecurityAction({
      userId: otherAdminId,
      operation: 'SIGN_OUT_EVERYWHERE',
      reason: 'Laptop reported stolen this morning',
    })
    expect(out).toMatchObject({ success: true, data: { sessionsEnded: 1 } })
    expect(await prisma.userSession.count({ where: { userId: otherAdminId, revokedAt: null } })).toBe(0)
    const signedOut = await prisma.auditEvent.findFirst({
      where: { affectedUserId: otherAdminId, action: AuditAction.AUTH_SIGNED_OUT_BY_OWNER },
    })
    expect(signedOut?.metadata).toMatchObject({ targetRole: 'ADMIN', sessionsEnded: 1 })
    // The signed-out user is told (in-app + email).
    const notices = await prisma.notification.findMany({
      where: { recipientId: otherAdminId, type: NotificationEventType.SIGNED_OUT_EVERYWHERE },
      select: { channel: true, title: true },
    })
    expect(notices.map((n) => n.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    expect(notices[0].title).toBe('You were signed out on all devices')

    const off = await performAccountSecurityAction({ userId: otherAdminId, operation: 'DEACTIVATE', reason: REASON })
    expect(off.success).toBe(true)

    await signInAs(approverId, UserRole.ADMIN)
    expect((await getStaffAccountForOwnerAction(otherAdminId)).success).toBe(false)
  })

  it('7. the older deactivate action follows the same staff rules', async () => {
    await signInAs(approverId, UserRole.ADMIN)
    const onAdmin = await deactivateUserAction({ userId: readerId, reason: 'ADMIN_ACTION' })
    expect(onAdmin).toMatchObject({ success: false, code: 'FORBIDDEN' })
    const onOwner = await deactivateUserAction({ userId: ownerId, reason: 'ADMIN_ACTION' })
    expect(onOwner).toMatchObject({ success: false, code: 'OWNER_ACCOUNT_PROTECTED' })
    const self = await deactivateUserAction({ userId: approverId, reason: 'ADMIN_ACTION' })
    expect(self).toMatchObject({ success: false, code: 'FORBIDDEN' })
  })
})
