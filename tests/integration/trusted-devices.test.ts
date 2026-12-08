import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { generateSync } from 'otplib'
import bcrypt from 'bcryptjs'
import { AdminPermission, MembershipStatus, UserDeactivationReason, UserRole } from '@/generated/prisma/enums'

/**
 * UF-04: trusted devices (skip the MFA login challenge on one browser for a while).
 */

const mockSessionHolder = {
  session: null as { user: { id: string; role: UserRole; email: string; sid?: string } } | null,
}

/** What the server action wrote with `cookies().set`, and what the browser "sends". */
const cookieJar = {
  set: [] as { name: string; value: string; options: Record<string, unknown> }[],
  incoming: new Map<string, string>(),
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      cookieJar.incoming.has(name) ? { name, value: cookieJar.incoming.get(name)! } : undefined,
    set: (name: string, value: string, options: Record<string, unknown>) => {
      cookieJar.set.push({ name, value, options })
    },
  })),
  headers: vi.fn(async () => new Headers({ 'user-agent': cookieJar.userAgent })),
}))

import { prisma } from '@/lib/prisma'
import { encryptMfaSecret } from '@/lib/authz/crypto'
import { enrollMfa, generateTotpSecret, resetUserMfa } from '@/lib/authz/mfa'
import { requireAuthenticatedSession } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { createUserSession, revokeAllUserSessions } from '@/lib/authz/sessions'
import { recordLoginAttempt, LOCKOUT_CONFIG } from '@/lib/authz/lockout'
import {
  consumePasswordSetupTokenAndSetPassword,
  issuePasswordSetupToken,
} from '@/lib/authz/tokens'
import { verifyMfaChallengeAction } from '@/models/auth/mfaActions'
import {
  getMyTrustedDevicesAction,
  revokeAllMyTrustedDevicesAction,
  revokeMyTrustedDeviceAction,
} from '@/models/auth/trustedDeviceActions'
import { deactivateUserAction } from '@/models/members/actions'
import {
  checkTrustedDeviceForSignIn,
  createTrustedDevice,
  hashTrustedDeviceToken,
  trustedDeviceCookieName,
} from '@/lib/services/trusted-device.service'
import { getSocietySetting, setSocietySetting } from '@/lib/services/society-settings.service'
import { AuditAction } from '@/lib/services/audit.service'
import { TrustedDeviceRevokeReason } from '@/lib/domain/trusted-device'
import { PasswordSetupTokenPurpose } from '@/generated/prisma/enums'

const TEST_32_BYTE_KEY = Buffer.alloc(32, 7).toString('base64')
const DAY_MS = 24 * 60 * 60 * 1000

describe('UF-04: trusted devices skip the MFA login challenge', () => {
  const timestamp = Date.now()
  const prefix = `test-uf04-${timestamp}`
  const PASSWORD = 'Trusted-Passw0rd-123'

  const adminSecret = generateTotpSecret()
  const memberSecret = generateTotpSecret()

  let adminId: string
  let memberId: string
  let otherMemberId: string

  /** A TOTP code for the time step `offset` steps from now (within the ±60s tolerance). */
  const totp = (secret: string, offset = 0) =>
    generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + offset * 30 })

  const pendingSession = (userId: string) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    })

  const signInAs = (id: string, role: UserRole, sid?: string) => {
    mockSessionHolder.session = { user: { id, role, email: `${id}@x`, ...(sid ? { sid } : {}) } }
  }

  /** Trusts a device for `userId` directly through the service; returns the raw cookie token. */
  const trust = async (userId: string) => (await createTrustedDevice({ userId, userAgent: cookieJar.userAgent })).rawToken

  const activeDeviceCount = (userId: string) =>
    prisma.trustedDevice.count({ where: { userId, revokedAt: null } })

  const makeMfaMember = async (suffix: string) =>
    prisma.user.create({
      data: {
        email: `${prefix}-${suffix}@test.com`,
        name: `Trusted ${suffix}`,
        role: UserRole.USER,
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(generateTotpSecret()),
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        hasSetPassword: true,
        membership: {
          create: { status: MembershipStatus.APPROVED, membershipNumber: `UF04-${suffix}-${timestamp}` },
        },
      },
    })

  beforeEach(() => {
    process.env.MFA_ENCRYPTION_KEY = TEST_32_BYTE_KEY
    delete process.env.MOCK_SESSION_USER
    cookieJar.set = []
    cookieJar.incoming.clear()
  })

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: prefix } },
      select: { id: true },
    })
    const ids = users.map((u) => u.id)
    await prisma.auditEvent.deleteMany({
      where: { OR: [{ actorId: { in: ids } }, { affectedUserId: { in: ids } }] },
    })
    await prisma.trustedDevice.deleteMany({ where: { userId: { in: ids } } })
    await prisma.userSession.deleteMany({ where: { userId: { in: ids } } })
    await prisma.loginAttempt.deleteMany({ where: { userId: { in: ids } } })
    await prisma.passwordSetupToken.deleteMany({ where: { userId: { in: ids } } })
    await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: ids } } })
    await prisma.membership.deleteMany({ where: { userId: { in: ids } } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
  })

  it('0. setup', async () => {
    const admin = await prisma.user.create({
      data: {
        email: `${prefix}-admin@test.com`,
        name: 'Uf04 Admin',
        role: UserRole.ADMIN,
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(adminSecret),
      },
    })
    adminId = admin.id
    await prisma.adminPermissionGrant.create({
      data: { adminUserId: adminId, permission: AdminPermission.MEMBERS_APPROVE, grantedById: adminId },
    })

    const member = await prisma.user.create({
      data: {
        email: `${prefix}-member@test.com`,
        name: 'Uf04 Member',
        role: UserRole.USER,
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(memberSecret),
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        hasSetPassword: true,
        membership: { create: { status: MembershipStatus.APPROVED, membershipNumber: `UF04-${timestamp}` } },
      },
    })
    memberId = member.id
    otherMemberId = (await makeMfaMember('other')).id

    expect(await getSocietySetting('mfaTrustedDeviceDays')).toBe(7)
  })

  it('1. the challenge with "don\'t ask on this device" sets a 7-day httpOnly cookie and records the device', async () => {
    const session = await pendingSession(adminId)
    signInAs(adminId, UserRole.ADMIN, session.id)

    const res = await verifyMfaChallengeAction({ code: totp(adminSecret), trustDevice: true })
    expect(res.success).toBe(true)
    expect(res.data?.deviceTrusted).toBe(true)

    expect(cookieJar.set).toHaveLength(1)
    const cookie = cookieJar.set[0]
    expect(cookie.name).toBe(trustedDeviceCookieName())
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' })
    const expires = cookie.options.expires as Date
    expect(Math.abs(expires.getTime() - (Date.now() + 7 * DAY_MS))).toBeLessThan(60_000)

    const device = await prisma.trustedDevice.findUnique({
      where: { tokenHash: hashTrustedDeviceToken(cookie.value) },
    })
    expect(device).toMatchObject({ userId: adminId, label: 'Chrome on Windows', revokedAt: null })
    expect(device?.expiresAt.getTime()).toBe(expires.getTime())
    // Only the hash is stored.
    expect(device?.tokenHash).not.toBe(cookie.value)

    const added = await prisma.auditEvent.count({
      where: { affectedUserId: adminId, action: AuditAction.AUTH_TRUSTED_DEVICE_ADDED },
    })
    expect(added).toBe(1)
  })

  it('2. the box unticked trusts nothing; a wrong code trusts nothing', async () => {
    const before = await activeDeviceCount(memberId)
    const s1 = await pendingSession(memberId)
    signInAs(memberId, UserRole.USER, s1.id)
    const plain = await verifyMfaChallengeAction({ code: totp(memberSecret) })
    expect(plain.success).toBe(true)
    expect(plain.data?.deviceTrusted).toBe(false)

    const s2 = await pendingSession(memberId)
    signInAs(memberId, UserRole.USER, s2.id)
    const wrong = await verifyMfaChallengeAction({ code: '000000', trustDevice: true })
    expect(wrong.success).toBe(false)

    expect(cookieJar.set).toHaveLength(0)
    expect(await activeDeviceCount(memberId)).toBe(before)
  })

  it('3. at the next sign-in the trusted device passes the challenge, but step-up still asks for a code', async () => {
    const token = await trust(memberId)

    const result = await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: token })
    expect(result.trusted).toBe(true)
    const device = await prisma.trustedDevice.findUnique({ where: { id: result.deviceId! } })
    expect(device?.lastUsedAt).not.toBeNull()
    const skipped = await prisma.auditEvent.count({
      where: { affectedUserId: memberId, action: AuditAction.AUTH_MFA_SKIPPED_TRUSTED_DEVICE },
    })
    expect(skipped).toBe(1)

    // auth.ts creates the session as MFA-verified when the device is trusted.
    const session = await createUserSession({ userId: memberId, role: UserRole.USER, mfaVerified: result.trusted })
    signInAs(memberId, UserRole.USER, session.id)
    const actor = await requireAuthenticatedSession()
    expect(actor.mfaPending).toBe(false)

    await expect(requireStepUp(actor)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
  })

  it("4. another user's cookie, an expired device, a revoked device or a junk token do not skip the challenge", async () => {
    const othersToken = await trust(otherMemberId)
    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: othersToken })).trusted).toBe(false)

    const expiredToken = await trust(memberId)
    await prisma.trustedDevice.update({
      where: { tokenHash: hashTrustedDeviceToken(expiredToken) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: expiredToken })).trusted).toBe(false)

    const revokedToken = await trust(memberId)
    await prisma.trustedDevice.update({
      where: { tokenHash: hashTrustedDeviceToken(revokedToken) },
      data: { revokedAt: new Date(), revokedReason: TrustedDeviceRevokeReason.USER_REVOKED },
    })
    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: revokedToken })).trusted).toBe(false)

    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: 'not-a-token' })).trusted).toBe(false)
    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: null })).trusted).toBe(false)
  })

  it('5. the setting at 0 turns the option off (existing devices are not honoured either)', async () => {
    const token = await trust(memberId)
    await setSocietySetting('mfaTrustedDeviceDays', 0)
    try {
      expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: token })).trusted).toBe(false)

      const s = await pendingSession(memberId)
      signInAs(memberId, UserRole.USER, s.id)
      const res = await verifyMfaChallengeAction({ code: totp(memberSecret, 1), trustDevice: true })
      expect(res.success).toBe(true)
      expect(res.data?.deviceTrusted).toBe(false)
      expect(cookieJar.set).toHaveLength(0)
    } finally {
      await setSocietySetting('mfaTrustedDeviceDays', 7)
    }
    expect((await checkTrustedDeviceForSignIn({ userId: memberId, rawToken: token })).trusted).toBe(true)
  })

  it('6. the security page lists own devices, marks this device, and revokes one or all', async () => {
    await prisma.trustedDevice.updateMany({ where: { userId: memberId }, data: { revokedAt: new Date() } })
    const current = await trust(memberId)
    await trust(memberId)
    const othersToken = await trust(otherMemberId)

    const session = await createUserSession({ userId: memberId, role: UserRole.USER, mfaVerified: true })
    signInAs(memberId, UserRole.USER, session.id)
    cookieJar.incoming.set(trustedDeviceCookieName(), current)

    const list = await getMyTrustedDevicesAction()
    expect(list.success).toBe(true)
    expect(list.data?.days).toBe(7)
    expect(list.data?.devices).toHaveLength(2)
    expect(list.data?.devices.filter((d) => d.isCurrent)).toHaveLength(1)

    // Cannot revoke someone else's device.
    const othersDevice = await prisma.trustedDevice.findUnique({
      where: { tokenHash: hashTrustedDeviceToken(othersToken) },
    })
    const foreign = await revokeMyTrustedDeviceAction(othersDevice!.id)
    expect(foreign.success).toBe(false)
    expect(foreign.code).toBe('NOT_FOUND')
    expect(await activeDeviceCount(otherMemberId)).toBeGreaterThan(0)

    const currentDevice = list.data!.devices.find((d) => d.isCurrent)!
    const one = await revokeMyTrustedDeviceAction(currentDevice.id)
    expect(one.success).toBe(true)
    const revoked = await prisma.trustedDevice.findUnique({ where: { id: currentDevice.id } })
    expect(revoked?.revokedReason).toBe(TrustedDeviceRevokeReason.USER_REVOKED)
    expect(await activeDeviceCount(memberId)).toBe(1)

    const all = await revokeAllMyTrustedDevicesAction()
    expect(all.success).toBe(true)
    expect(all.data?.count).toBe(1)
    expect(await activeDeviceCount(memberId)).toBe(0)
    // Rows are kept for the audit trail.
    expect(await prisma.trustedDevice.count({ where: { userId: memberId } })).toBeGreaterThan(2)
  })

  describe('7. every revocation trigger revokes all of the user\'s devices', () => {
    const expectAllRevoked = async (userId: string, reason: string) => {
      expect(await activeDeviceCount(userId)).toBe(0)
      const rows = await prisma.trustedDevice.findMany({ where: { userId, revokedReason: reason } })
      expect(rows.length).toBeGreaterThanOrEqual(2)
      const audit = await prisma.auditEvent.findFirst({
        where: { affectedUserId: userId, action: AuditAction.AUTH_TRUSTED_DEVICE_REVOKED },
        orderBy: { createdAt: 'desc' },
      })
      expect((audit?.metadata as { reason?: string })?.reason).toBe(reason)
    }

    it('password set or reset', async () => {
      const user = await makeMfaMember('pw')
      await trust(user.id)
      await trust(user.id)
      const { rawToken } = await issuePasswordSetupToken({
        userId: user.id,
        purpose: PasswordSetupTokenPurpose.RESET_PASSWORD,
      })
      await consumePasswordSetupTokenAndSetPassword({
        rawToken,
        passwordHash: await bcrypt.hash('New-Passw0rd-456', 4),
        purpose: PasswordSetupTokenPurpose.RESET_PASSWORD,
      })
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.PASSWORD_CHANGED)
    })

    it('MFA reset by staff', async () => {
      const user = await makeMfaMember('mfareset')
      await trust(user.id)
      await trust(user.id)
      await resetUserMfa(user.id, adminId)
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.MFA_RESET)
    })

    it('new backup codes (re-enrolling MFA)', async () => {
      const user = await makeMfaMember('enrol')
      await trust(user.id)
      await trust(user.id)
      const secret = generateTotpSecret()
      await enrollMfa({ userId: user.id, secret, token: totp(secret) })
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.BACKUP_CODES_REPLACED)
    })

    it('"sign out all sessions"', async () => {
      const user = await makeMfaMember('signout')
      await trust(user.id)
      await trust(user.id)
      await revokeAllUserSessions(user.id)
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.ALL_SESSIONS_REVOKED)
    })

    it('account deactivated', async () => {
      const user = await makeMfaMember('deact')
      await trust(user.id)
      await trust(user.id)
      const adminSession = await createUserSession({ userId: adminId, role: UserRole.ADMIN, mfaVerified: true })
      signInAs(adminId, UserRole.ADMIN, adminSession.id)
      const res = await deactivateUserAction({ userId: user.id, reason: UserDeactivationReason.ADMIN_ACTION })
      expect(res.success).toBe(true)
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.ACCOUNT_DEACTIVATED)
    })

    it('account locked after repeated failed sign-ins', async () => {
      const user = await makeMfaMember('lock')
      await trust(user.id)
      await trust(user.id)
      for (let i = 0; i < LOCKOUT_CONFIG.maxFailures; i++) {
        await recordLoginAttempt({ email: user.email, succeeded: false, userId: user.id })
      }
      const locked = await prisma.user.findUnique({ where: { id: user.id }, select: { lockedUntil: true } })
      expect(locked?.lockedUntil).not.toBeNull()
      await expectAllRevoked(user.id, TrustedDeviceRevokeReason.ACCOUNT_LOCKED)
    })
  })
})
