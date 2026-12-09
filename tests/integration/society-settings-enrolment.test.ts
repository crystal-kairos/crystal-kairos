import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import {
  AdminPermission,
  MembershipStatus,
  SavingsFrequency,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'

const mockSessionHolder = {
  session: null as {
    user: { id: string; role: UserRole; email: string; name?: string; sid?: string }
  } | null,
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
import { AuditAction } from '@/lib/services/audit.service'
import {
  getSocietySetting,
  setSocietySetting,
  setSocietySettingInTx,
} from '@/lib/services/society-settings.service'
import {
  getSocietySettingsAction,
  updateSocietySettingAction,
  updateSocietySettingsAction,
} from '@/models/admin/society-settings-actions'
import { createSavingsForMemberAction } from '@/models/admin/savingsActions'
import { addMemberToEAjoGroupAction } from '@/models/admin/eajoActions'
import { acquireSuiteLock, type SuiteLock } from '../support/suite-lock'

describe('UF-05: Society settings tab and enrol-on-behalf switches', { timeout: 60_000 }, () => {
  const prefix = `uf05-${Date.now()}`
  let suiteLock: SuiteLock
  let owner: { id: string; email: string; name: string }
  let settingsAdminId: string
  let plainAdminId: string
  let memberId: string
  let productId: string
  const createdUserIds: string[] = []

  const newSession = async (
    userId: string,
    opts: { mfaVerified?: boolean; stepUpMinutesAgo?: number } = {},
  ) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        mfaVerifiedAt: opts.mfaVerified === false ? null : new Date(),
        stepUpAt:
          typeof opts.stepUpMinutesAgo === 'number'
            ? new Date(Date.now() - opts.stepUpMinutesAgo * 60 * 1000)
            : null,
      },
    })

  const signIn = (
    user: { id: string; email: string; role: UserRole; name?: string },
    sid?: string,
  ) => {
    mockSessionHolder.session = { user: { ...user, sid } }
  }

  beforeAll(async () => {
    suiteLock = await acquireSuiteLock('society-settings-enrolment')

    // Ensure clean default state before the suite begins.
    await prisma.societySetting.deleteMany({
      where: { key: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
    })

    const existingOwner = await prisma.user.findFirst({
      where: { role: UserRole.OWNER },
      select: { id: true, email: true, name: true },
    })
    if (!existingOwner) {
      throw new Error('Test database must contain an OWNER user (see CLAUDE.md).')
    }
    owner = existingOwner

    const settingsAdmin = await prisma.user.create({
      data: {
        email: `${prefix}-settings-admin@example.test`,
        username: `${prefix}-settings-admin`,
        name: 'UF05 Settings Admin',
        role: UserRole.ADMIN,
        mfaEnabled: true,
        adminPermissionGrants: {
          create: [
            { permission: AdminPermission.SOCIETY_SETTINGS_MANAGE, grantedById: owner.id },
            { permission: AdminPermission.SAVINGS_MANAGE, grantedById: owner.id },
            { permission: AdminPermission.EAJO_MANAGE, grantedById: owner.id },
          ],
        },
      },
    })
    settingsAdminId = settingsAdmin.id
    createdUserIds.push(settingsAdminId)

    const plainAdmin = await prisma.user.create({
      data: {
        email: `${prefix}-plain-admin@example.test`,
        username: `${prefix}-plain-admin`,
        name: 'UF05 Plain Admin',
        role: UserRole.ADMIN,
        mfaEnabled: true,
      },
    })
    plainAdminId = plainAdmin.id
    createdUserIds.push(plainAdminId)

    const member = await prisma.user.create({
      data: {
        email: `${prefix}-member@example.test`,
        username: `${prefix}-member`,
        name: 'UF05 Member',
        role: UserRole.USER,
        membership: {
          create: {
            status: MembershipStatus.PENDING,
          },
        },
      },
    })
    memberId = member.id
    createdUserIds.push(memberId)

    const product = await prisma.savingsProduct.create({
      data: {
        title: `UF05 Savings ${prefix}`,
        description: 'Test product for UF-05',
        type: SavingsType.REGULAR,
        icon: 'piggy-bank',
        isActive: true,
        createdBy: owner.id,
      },
    })
    productId = product.id
  })

  beforeEach(() => {
    mockSessionHolder.session = null
  })

  afterAll(async () => {
    await prisma.societySetting.deleteMany({
      where: { key: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
    })
    if (productId) {
      await prisma.savingsProduct.deleteMany({ where: { id: productId } })
    }
    if (createdUserIds.length > 0) {
      await prisma.adminPermissionGrant.deleteMany({
        where: { adminUserId: { in: createdUserIds } },
      })
      await prisma.userSession.deleteMany({
        where: { userId: { in: createdUserIds } },
      })
      await prisma.membership.deleteMany({
        where: { userId: { in: createdUserIds } },
      })
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
    }
    await suiteLock?.release()
  })

  it('defaults both enrol-on-behalf settings to false', async () => {
    expect(await getSocietySetting('allowStaffEnrolSavings')).toBe(false)
    expect(await getSocietySetting('allowStaffEnrolEAjo')).toBe(false)
  })

  it('enforces read permissions on getSocietySettingsAction and returns canEdit=true only for OWNER', async () => {
    // Unauthenticated
    const anon = await getSocietySettingsAction()
    expect(anon.success).toBe(false)
    if (!anon.success) expect(anon.code).toBe('UNAUTHENTICATED')

    // Member
    signIn({ id: memberId, email: `${prefix}-member@example.test`, role: UserRole.USER })
    const memberRes = await getSocietySettingsAction()
    expect(memberRes.success).toBe(false)
    if (!memberRes.success) expect(memberRes.code).toBe('FORBIDDEN')

    // Admin without settings/staff permission
    signIn({ id: plainAdminId, email: `${prefix}-plain-admin@example.test`, role: UserRole.ADMIN })
    const plainRes = await getSocietySettingsAction()
    expect(plainRes.success).toBe(false)
    if (!plainRes.success) expect(plainRes.code).toBe('FORBIDDEN')

    // Admin with SOCIETY_SETTINGS_MANAGE -> read-only
    signIn({
      id: settingsAdminId,
      email: `${prefix}-settings-admin@example.test`,
      role: UserRole.ADMIN,
    })
    const adminRes = await getSocietySettingsAction()
    expect(adminRes.success).toBe(true)
    if (adminRes.success) {
      expect(adminRes.data.canEdit).toBe(false)
      expect(adminRes.data.values.allowStaffEnrolSavings).toBe(false)
      expect(adminRes.data.values.allowStaffEnrolEAjo).toBe(false)
    }

    // OWNER -> editable
    signIn({ id: owner.id, email: owner.email, role: UserRole.OWNER, name: owner.name })
    const ownerRes = await getSocietySettingsAction()
    expect(ownerRes.success).toBe(true)
    if (ownerRes.success) {
      expect(ownerRes.data.canEdit).toBe(true)
    }
  })

  it('refuses setting updates from non-owners and from owners without fresh step-up', async () => {
    // Even an admin with SOCIETY_SETTINGS_MANAGE and fresh step-up is refused
    const adminSession = await newSession(settingsAdminId, { stepUpMinutesAgo: 0 })
    signIn(
      { id: settingsAdminId, email: `${prefix}-settings-admin@example.test`, role: UserRole.ADMIN },
      adminSession.id,
    )
    const adminUpdate = await updateSocietySettingAction({
      key: 'allowStaffEnrolSavings',
      value: true,
    })
    expect(adminUpdate.success).toBe(false)
    if (!adminUpdate.success) expect(adminUpdate.code).toBe('FORBIDDEN')

    // Owner without step-up -> STEP_UP_REQUIRED
    const noStepUpSession = await newSession(owner.id)
    signIn(
      { id: owner.id, email: owner.email, role: UserRole.OWNER, name: owner.name },
      noStepUpSession.id,
    )
    const unstepped = await updateSocietySettingAction({
      key: 'allowStaffEnrolSavings',
      value: true,
    })
    expect(unstepped.success).toBe(false)
    if (!unstepped.success) expect(unstepped.code).toBe('STEP_UP_REQUIRED')

    // Setting remains false
    expect(await getSocietySetting('allowStaffEnrolSavings')).toBe(false)
  })

  it('rejects unknown setting keys and invalid values even for a stepped-up OWNER', async () => {
    const steppedSession = await newSession(owner.id, { stepUpMinutesAgo: 0 })
    signIn(
      { id: owner.id, email: owner.email, role: UserRole.OWNER, name: owner.name },
      steppedSession.id,
    )

    const unknown = await updateSocietySettingAction({ key: 'madeUpSetting', value: true })
    expect(unknown.success).toBe(false)
    if (!unknown.success) expect(unknown.code).toBe('UNKNOWN_SETTING')

    const badType = await updateSocietySettingAction({
      key: 'allowStaffEnrolSavings',
      value: 'true',
    })
    expect(badType.success).toBe(false)
    if (!badType.success) {
      expect(badType.code).toBe('VALIDATION_ERROR')
      expect(badType.fieldErrors?.allowStaffEnrolSavings?.length).toBeGreaterThan(0)
    }
  })

  it('allows stepped-up OWNER to update settings, audits old and new values, and skips no-op writes', async () => {
    const steppedSession = await newSession(owner.id, { stepUpMinutesAgo: 0 })
    signIn(
      { id: owner.id, email: owner.email, role: UserRole.OWNER, name: owner.name },
      steppedSession.id,
    )

    const beforeAuditCount = await prisma.auditEvent.count({
      where: {
        action: AuditAction.SETTING_CHANGED,
        entityType: 'SocietySetting',
        entityId: 'allowStaffEnrolSavings',
      },
    })

    const updateRes = await updateSocietySettingsAction([
      { key: 'allowStaffEnrolSavings', value: true },
    ])
    expect(updateRes.success).toBe(true)
    if (updateRes.success) {
      expect(updateRes.data.updatedKeys).toEqual(['allowStaffEnrolSavings'])
      expect(updateRes.data.values.allowStaffEnrolSavings).toBe(true)
    }
    expect(await getSocietySetting('allowStaffEnrolSavings')).toBe(true)

    const latestAudit = await prisma.auditEvent.findFirst({
      where: {
        action: AuditAction.SETTING_CHANGED,
        entityType: 'SocietySetting',
        entityId: 'allowStaffEnrolSavings',
      },
      orderBy: { createdAt: 'desc' },
    })
    expect(latestAudit).toBeTruthy()
    expect(latestAudit?.actorId).toBe(owner.id)
    expect(latestAudit?.actorRole).toBe(UserRole.OWNER)
    expect(latestAudit?.beforeState).toMatchObject({ key: 'allowStaffEnrolSavings', value: false })
    expect(latestAudit?.afterState).toMatchObject({ key: 'allowStaffEnrolSavings', value: true })
    expect(latestAudit?.metadata).toMatchObject({
      key: 'allowStaffEnrolSavings',
      oldValue: false,
      newValue: true,
    })

    // Re-submitting the same value is a no-op (no duplicate audit event)
    const noopRes = await updateSocietySettingAction({
      key: 'allowStaffEnrolSavings',
      value: true,
    })
    expect(noopRes.success).toBe(true)
    if (noopRes.success) {
      expect(noopRes.data.updatedKeys).toEqual([])
    }
    const afterNoopCount = await prisma.auditEvent.count({
      where: {
        action: AuditAction.SETTING_CHANGED,
        entityType: 'SocietySetting',
        entityId: 'allowStaffEnrolSavings',
      },
    })
    expect(afterNoopCount).toBe(beforeAuditCount + 1)

    // Turn back off and verify oldValue=true, newValue=false
    const offRes = await updateSocietySettingAction({
      key: 'allowStaffEnrolSavings',
      value: false,
    })
    expect(offRes.success).toBe(true)
    const offAudit = await prisma.auditEvent.findFirst({
      where: {
        action: AuditAction.SETTING_CHANGED,
        entityType: 'SocietySetting',
        entityId: 'allowStaffEnrolSavings',
      },
      orderBy: { createdAt: 'desc' },
    })
    expect(offAudit?.beforeState).toMatchObject({ key: 'allowStaffEnrolSavings', value: true })
    expect(offAudit?.afterState).toMatchObject({ key: 'allowStaffEnrolSavings', value: false })
  })

  it('gates createSavingsForMemberAction and addMemberToEAjoGroupAction independently behind their switches', async () => {
    await setSocietySetting('allowStaffEnrolSavings', false, owner.id)
    await setSocietySetting('allowStaffEnrolEAjo', false, owner.id)

    signIn({
      id: settingsAdminId,
      email: `${prefix}-settings-admin@example.test`,
      role: UserRole.ADMIN,
    })

    // Both off -> both refuse with STAFF_ENROLMENT_DISABLED
    const savingsOff = await createSavingsForMemberAction({
      userId: memberId,
      productId,
      durationMonths: 6,
      targetAmount: 1000,
      frequency: SavingsFrequency.MONTHLY,
    })
    expect(savingsOff.success).toBe(false)
    expect((savingsOff as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')

    const eajoOff = await addMemberToEAjoGroupAction({
      userId: memberId,
      groupId: '00000000-0000-4000-8000-000000000999',
      payoutPosition: 1,
      guarantorEmail: 'nobody@example.test',
    })
    expect(eajoOff.success).toBe(false)
    expect((eajoOff as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')

    // Enable ONLY savings -> savings passes gate (fails on member eligibility), e-ajo still disabled
    await setSocietySetting('allowStaffEnrolSavings', true, owner.id)

    const savingsOn = await createSavingsForMemberAction({
      userId: memberId,
      productId,
      durationMonths: 6,
      targetAmount: 1000,
      frequency: SavingsFrequency.MONTHLY,
    })
    expect(savingsOn.success).toBe(false)
    expect((savingsOn as { code?: string }).code).toBe('INELIGIBLE_FOR_PRODUCT')

    const eajoStillOff = await addMemberToEAjoGroupAction({
      userId: memberId,
      groupId: '00000000-0000-4000-8000-000000000999',
      payoutPosition: 1,
      guarantorEmail: 'nobody@example.test',
    })
    expect(eajoStillOff.success).toBe(false)
    expect((eajoStillOff as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')

    // Enable ONLY e-ajo -> e-ajo passes gate (fails on guarantor lookup), savings disabled again
    await setSocietySetting('allowStaffEnrolSavings', false, owner.id)
    await setSocietySetting('allowStaffEnrolEAjo', true, owner.id)

    const savingsOffAgain = await createSavingsForMemberAction({
      userId: memberId,
      productId,
      durationMonths: 6,
      targetAmount: 1000,
      frequency: SavingsFrequency.MONTHLY,
    })
    expect(savingsOffAgain.success).toBe(false)
    expect((savingsOffAgain as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')

    const eajoOn = await addMemberToEAjoGroupAction({
      userId: memberId,
      groupId: '00000000-0000-4000-8000-000000000999',
      payoutPosition: 1,
      guarantorEmail: 'nobody@example.test',
    })
    expect(eajoOn.success).toBe(false)
    expect((eajoOn as { code?: string }).code).toBe('GUARANTOR_NOT_FOUND')
  })
  it('writes several settings in one transaction: a failure rolls back every change and its audit event', async () => {
    await prisma.societySetting.deleteMany({
      where: { key: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
    })
    const auditBefore = await prisma.auditEvent.count({
      where: { action: AuditAction.SETTING_CHANGED, entityId: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
    })

    await expect(
      prisma.$transaction(async (tx) => {
        await setSocietySettingInTx(tx, 'allowStaffEnrolSavings', true, owner.id)
        await setSocietySettingInTx(tx, 'allowStaffEnrolEAjo', true, owner.id)
        throw new Error('simulated failure after both writes')
      }),
    ).rejects.toThrow('simulated failure')

    expect(await getSocietySetting('allowStaffEnrolSavings')).toBe(false)
    expect(await getSocietySetting('allowStaffEnrolEAjo')).toBe(false)
    expect(
      await prisma.auditEvent.count({
        where: { action: AuditAction.SETTING_CHANGED, entityId: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
      }),
    ).toBe(auditBefore)
  })
})
