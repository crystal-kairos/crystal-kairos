import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import {
  AdminPermission,
  MembershipStatus,
  NotificationChannel,
  NotificationEventType,
  ProfileChangeType,
  UserRole,
  WalletWithdrawalStatus,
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

const ipHolder = { ip: '198.51.100.77' }
vi.mock('@/lib/authz/client-ip', () => ({
  getRequestClientIp: vi.fn(async () => ipHolder.ip),
}))

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import { AuditAction } from '@/lib/services/audit.service'
import { setBankProviderForTesting } from '@/lib/banking/paystack.provider'
import type { IBankProvider } from '@/lib/banking/provider'
import {
  getSocietySettingsAction,
  updateSocietySettingsAction,
} from '@/models/admin/society-settings-actions'
import {
  addBankAccountAction,
  overrideBankAccountNamePolicyAction,
  setPrimaryBankAccountAction,
} from '@/models/members/actions'
import {
  requestBankDetailsChangeAction,
  requestPrimaryBankAccountChangeAction,
} from '@/models/members/profile-change-actions'
import { approveProfileChangeRequestAction } from '@/models/admin/profile-change-actions'
import { resolveRegistrationAccountNameAction } from '@/models/auth/registration-bank'
import { register } from '@/models/auth/query'
import { getProfileCompletion } from '@/lib/services/profile.service'
import {
  approveWalletWithdrawal,
  recordWalletWithdrawalPaid,
  requestWalletWithdrawal,
} from '@/lib/services/withdrawal.service'
import { postJournalEntry } from '@/lib/services/ledger.service'
import { LedgerAccountType } from '@/generated/prisma/enums'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { acquireSuiteLock, type SuiteLock } from '../support/suite-lock'
import { runBankNamePolicyComplianceJob } from '@/lib/jobs/bank-name-policy-compliance.job'
import { JOBS } from '@/lib/jobs/registry'
import {
  bankNamePolicyDedupeKey,
  findMembersFailingBankNamePolicy,
  notifyMembersAffectedByBankPolicyTightening,
} from '@/lib/services/bank-policy-notifications'
import { getSocietySetting, setSocietySettingInTx } from '@/lib/services/society-settings.service'
import type { StaffActor } from '@/lib/authz/guards'

describe('UF-09: Bank name-match policy end-to-end integration', { timeout: 60_000 }, () => {
  const prefix = `uf09-${Date.now()}-${Math.floor(Math.random() * 1e5)}`
  let suiteLock: SuiteLock
  let owner: { id: string; email: string; name: string }
  let staffAdmin: { id: string; email: string; name: string }
  let secondStaffAdmin: { id: string; email: string; name: string }
  const createdUserIds: string[] = []
  let accSeq = 100000
  const nextAcc = (lead = '4') => `${lead}${String(Date.now()).slice(-3)}${String(++accSeq)}`

  const mockNames = new Map<string, string>()

  const mockBankProvider: IBankProvider = {
    async listBanks() {
      return [
        { code: '058', name: 'Guaranty Trust Bank', active: true },
        { code: '044', name: 'Access Bank', active: true },
      ]
    },
    async resolveAccount(bankCode: string, accountNumber: string) {
      const resolved = mockNames.get(accountNumber)
      if (!resolved) {
        throw new Error('Could not resolve account number')
      }
      return { bankCode, accountNumber, accountName: resolved }
    },
  }

  const newSteppedUpSession = (userId: string) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        mfaVerifiedAt: new Date(),
        stepUpAt: new Date(),
      },
    })

  const newPlainSession = (userId: string) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        mfaVerifiedAt: new Date(),
        stepUpAt: null,
      },
    })

  const signIn = (
    user: { id: string; email: string; role: UserRole; name?: string },
    sid?: string,
  ) => {
    mockSessionHolder.session = { user: { ...user, sid } }
  }

  async function createFullMember(tag: string, fullName: string) {
    const user = await prisma.user.create({
      data: {
        email: `${prefix}-${tag}@example.test`,
        username: `${prefix}-${tag}`,
        name: fullName,
        role: UserRole.USER,
        isActive: true,
        mfaEnabled: false,
        photoUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
        userInfo: {
          create: {
            phoneNumber: `+23480${String(Math.floor(10000000 + Math.random() * 89999999))}`,
            address: '10 Victoria Island, Lagos',
            dateOfBirth: new Date('1990-04-12'),
            gender: 'MALE',
            occupation: 'Engineer',
          },
        },
        nextOfKin: {
          create: {
            name: 'Kin Person',
            phoneNumber: '+2348099887766',
            relationship: 'SPOUSE',
            occupation: 'Teacher',
            address: '10 Victoria Island, Lagos',
            bankName: 'Access Bank',
            accountNumber: '0111222333',
            accountName: 'Kin Person',
          },
        },
        membership: {
          create: {
            status: MembershipStatus.APPROVED,
            membershipNumber: `UF09-${tag}-${Date.now().toString().slice(-4)}`,
          },
        },
      },
    })
    createdUserIds.push(user.id)
    return user
  }

  async function fundMemberWallet(memberId: string, amount: number, key: string) {
    await prisma.$transaction((tx) =>
      postJournalEntry(tx, {
        effectiveDate: parseDateOnly(lagosToday()),
        sourceType: 'OPENING_BALANCE',
        sourceId: memberId,
        idempotencyKey: `uf09-fund:${prefix}:${key}`,
        description: 'UF-09 test wallet credit',
        postedById: owner.id,
        lines: [
          {
            accountType: LedgerAccountType.COOPERATIVE_CASH,
            debit: new Prisma.Decimal(amount),
            credit: new Prisma.Decimal(0),
          },
          {
            accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY,
            memberId,
            debit: new Prisma.Decimal(0),
            credit: new Prisma.Decimal(amount),
          },
        ],
      }),
    )
  }

  beforeAll(async () => {
    suiteLock = await acquireSuiteLock('society-settings-bank-name-policy')
    setBankProviderForTesting(mockBankProvider)

    await prisma.societySetting.deleteMany({
      where: { key: { in: ['bankNamePolicy', 'mfaTrustedDeviceDays'] } },
    })

    const existingOwner = await prisma.user.findFirst({
      where: { role: UserRole.OWNER },
      select: { id: true, email: true, name: true },
    })
    if (!existingOwner) {
      throw new Error('Test database must contain an OWNER user.')
    }
    owner = existingOwner

    staffAdmin = await prisma.user.create({
      data: {
        email: `${prefix}-admin1@example.test`,
        username: `${prefix}-admin1`,
        name: 'UF09 Admin One',
        role: UserRole.ADMIN,
        mfaEnabled: true,
        adminPermissionGrants: {
          create: [
            { permission: AdminPermission.PROFILE_CHANGES_REVIEW, grantedById: owner.id },
            { permission: AdminPermission.WALLET_WITHDRAWALS_REVIEW, grantedById: owner.id },
            { permission: AdminPermission.SOCIETY_SETTINGS_MANAGE, grantedById: owner.id },
          ],
        },
      },
    })
    createdUserIds.push(staffAdmin.id)

    secondStaffAdmin = await prisma.user.create({
      data: {
        email: `${prefix}-admin2@example.test`,
        username: `${prefix}-admin2`,
        name: 'UF09 Admin Two',
        role: UserRole.ADMIN,
        mfaEnabled: true,
        adminPermissionGrants: {
          create: [
            { permission: AdminPermission.WALLET_WITHDRAWALS_REVIEW, grantedById: owner.id },
          ],
        },
      },
    })
    createdUserIds.push(secondStaffAdmin.id)
  })

  beforeEach(() => {
    mockSessionHolder.session = null
    ipHolder.ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
  })

  afterAll(async () => {
    setBankProviderForTesting(null)
    await prisma.societySetting.deleteMany({
      where: { key: { in: ['bankNamePolicy', 'mfaTrustedDeviceDays'] } },
    })

    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { recipientId: { in: createdUserIds } },
      })
      await prisma.auditEvent.deleteMany({
        where: {
          OR: [
            { actorId: { in: createdUserIds } },
            { affectedUserId: { in: createdUserIds } },
          ],
        },
      })
      await prisma.walletWithdrawal.deleteMany({
        where: { memberId: { in: createdUserIds } },
      })
      await prisma.disbursement.deleteMany({
        where: { recipientUserId: { in: createdUserIds } },
      })
      const entries = await prisma.journalEntry.findMany({
        where: { idempotencyKey: { startsWith: `uf09-fund:${prefix}:` } },
        select: { id: true },
      })
      const wdEntries = await prisma.journalEntry.findMany({
        where: { lines: { some: { memberId: { in: createdUserIds } } } },
        select: { id: true },
      })
      const allEntryIds = [...new Set([...entries, ...wdEntries].map((e) => e.id))]
      if (allEntryIds.length > 0) {
        await prisma.journalLine.deleteMany({ where: { journalEntryId: { in: allEntryIds } } })
        await prisma.journalEntry.deleteMany({ where: { id: { in: allEntryIds } } })
      }
      await prisma.profileChangeRequest.deleteMany({
        where: { userId: { in: createdUserIds } },
      })
      await prisma.storedFile.deleteMany({
        where: {
          OR: [
            { uploadedById: { in: createdUserIds } },
            { ownerUserId: { in: createdUserIds } },
          ],
        },
      })
      await prisma.privacyConsent.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.bankAccount.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.nextOfKin.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.membership.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.userInfo.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.userSession.deleteMany({ where: { userId: { in: createdUserIds } } })
      await prisma.adminPermissionGrant.deleteMany({
        where: { adminUserId: { in: createdUserIds } },
      })
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
    }

    await prisma.userSession.deleteMany({ where: { userId: owner.id } })
    await suiteLock?.release()
  })

  it('1. exposes bankNamePolicy (PARTIAL) and mfaTrustedDeviceDays (7) in the Society settings tab', async () => {
    const ownerSession = await newSteppedUpSession(owner.id)
    signIn({ ...owner, role: UserRole.OWNER }, ownerSession.id)

    const loaded = await getSocietySettingsAction()
    expect(loaded.success).toBe(true)
    expect(loaded.data?.values.bankNamePolicy).toBe('PARTIAL')
    expect(loaded.data?.values.mfaTrustedDeviceDays).toBe(7)

    const updated = await updateSocietySettingsAction([
      { key: 'mfaTrustedDeviceDays', value: 14 },
    ])
    expect(updated.success).toBe(true)
    expect(updated.data?.values.mfaTrustedDeviceDays).toBe(14)

    // Restore default
    await updateSocietySettingsAction([{ key: 'mfaTrustedDeviceDays', value: 7 }])
  })

  it('2. enforces bankNamePolicy during registration lookup and register()', async () => {
    const mismatchAcc = nextAcc('4')
    const matchAcc = nextAcc('4')
    mockNames.set(mismatchAcc, 'TOTALLY DIFFERENT PERSON')
    mockNames.set(matchAcc, 'RABIU TUNDE')

    // Public lookup with memberName returns early nameMatch preview without leaking extra data
    const previewMismatch = await resolveRegistrationAccountNameAction({
      bankCode: '058',
      accountNumber: mismatchAcc,
      email: `${prefix}-reg1@example.test`,
      memberName: 'Tunde James Rabiu',
    })
    expect(previewMismatch.success).toBe(true)
    if (previewMismatch.success) {
      expect(previewMismatch.accountName).toBe('TOTALLY DIFFERENT PERSON')
      expect(previewMismatch.nameMatch?.isMatch).toBe(false)
      expect(previewMismatch.nameMatch?.policy).toBe('PARTIAL')
    }

    // register() blocks mismatched account under PARTIAL
    const regBlocked = await register(
      {
        name: 'Tunde James Rabiu',
        email: `${prefix}-reg-blocked@example.test`,
        phoneNumber: `0807${String(Math.floor(1000000 + Math.random() * 8999999))}`,
        dateOfBirth: '1990-06-15',
      },
      { bankCode: '058', accountNumber: mismatchAcc },
    )
    expect(regBlocked.success).toBe(false)
    expect(regBlocked.code).toBe('BANK_NAME_POLICY_MISMATCH')

    // register() accepts 2-of-3 match under PARTIAL
    const regOk = await register(
      {
        name: 'Tunde James Rabiu',
        email: `${prefix}-reg-ok@example.test`,
        phoneNumber: `0807${String(Math.floor(1000000 + Math.random() * 8999999))}`,
        dateOfBirth: '1990-06-15',
      },
      { bankCode: '058', accountNumber: matchAcc },
    )
    expect(regOk.success).toBe(true)
    if (regOk.user?.id) createdUserIds.push(regOk.user.id)
  })

  it('3. enforces staff override rules (>= 10 char reason + step-up + BANK.NAME_POLICY_OVERRIDDEN without full account number)', async () => {
    const member = await createFullMember('override', 'Tunde James Rabiu')
    const mismatchAcc = nextAcc('5')
    mockNames.set(mismatchAcc, 'CORPORATE TRADING ENTERPRISE')

    // Member cannot add a mismatched account
    signIn({ ...member, role: UserRole.USER })
    const memberBlocked = await addBankAccountAction(member.id, {
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: mismatchAcc,
    })
    expect(memberBlocked.success).toBe(false)
    expect(memberBlocked.code).toBe('NAME_MISMATCH')

    // Staff without reason is blocked
    const plainAdminSession = await newPlainSession(staffAdmin.id)
    signIn({ ...staffAdmin, role: UserRole.ADMIN }, plainAdminSession.id)
    const noReason = await addBankAccountAction(member.id, {
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: mismatchAcc,
    })
    expect(noReason.success).toBe(false)
    expect(noReason.code).toBe('NAME_OVERRIDE_REASON_REQUIRED')

    // Staff with short reason (< 10 chars) is blocked
    const shortReason = await addBankAccountAction(member.id, {
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: mismatchAcc,
      nameOverrideReason: 'Too short',
    })
    expect(shortReason.success).toBe(false)
    expect(shortReason.code).toBe('NAME_OVERRIDE_REASON_REQUIRED')

    // Staff with valid reason but NO step-up is blocked
    const noStepUp = await addBankAccountAction(member.id, {
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: mismatchAcc,
      nameOverrideReason: 'Verified sole proprietor business registration certificate.',
    })
    expect(noStepUp.success).toBe(false)
    expect(noStepUp.code).toBe('STEP_UP_REQUIRED')

    // Staff WITH step-up + valid reason succeeds, marks override, and audits cleanly
    const steppedAdminSession = await newSteppedUpSession(staffAdmin.id)
    signIn({ ...staffAdmin, role: UserRole.ADMIN }, steppedAdminSession.id)
    const staffOk = await addBankAccountAction(member.id, {
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber: mismatchAcc,
      nameOverrideReason: 'Verified sole proprietor business registration certificate.',
    })
    expect(staffOk.success).toBe(true)
    expect(staffOk.data?.nameCheckOverrideAt).not.toBeNull()
    expect(staffOk.data?.nameCheckOverrideBy).toBe(staffAdmin.id)

    const overrideAudit = await prisma.auditEvent.findFirst({
      where: {
        action: AuditAction.BANK_NAME_POLICY_OVERRIDDEN,
        entityId: staffOk.data!.id,
      },
    })
    expect(overrideAudit).not.toBeNull()
    expect(overrideAudit?.actorId).toBe(staffAdmin.id)
    expect(overrideAudit?.affectedUserId).toBe(member.id)
    const meta = overrideAudit?.metadata as Record<string, unknown>
    expect(meta.policy).toBe('PARTIAL')
    expect(meta.reason).toBe('Verified sole proprietor business registration certificate.')
    // Full account number must NEVER appear in audit metadata
    expect(JSON.stringify(meta)).not.toContain(mismatchAcc)
  })

  it('4. blocks non-compliant accounts from becoming primary and enforces override on BANK_DETAILS approval', async () => {
    const member = await createFullMember('primary', 'Tunde James Rabiu')
    const primaryAcc = nextAcc('6')
    const mismatchSecondaryAcc = nextAcc('6')
    const mismatchEditAcc = nextAcc('6')
    mockNames.set(primaryAcc, 'RABIU TUNDE JAMES')
    mockNames.set(mismatchSecondaryAcc, 'UNRELATED PERSON ACCOUNT')
    mockNames.set(mismatchEditAcc, 'ANOTHER UNRELATED NAME')

    await prisma.bankAccount.create({
      data: {
        userId: member.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: primaryAcc,
        accountName: 'RABIU TUNDE JAMES',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })
    const nonCompliantSecondary = await prisma.bankAccount.create({
      data: {
        userId: member.id,
        bankCode: '044',
        bankName: 'Access Bank',
        accountNumber: mismatchSecondaryAcc,
        accountName: 'UNRELATED PERSON ACCOUNT',
        isPrimary: false,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })

    // Member cannot request non-compliant account as primary
    signIn({ ...member, role: UserRole.USER })
    const primaryReq = await requestPrimaryBankAccountChangeAction(nonCompliantSecondary.id)
    expect(primaryReq.success).toBe(false)
    expect(primaryReq.code).toBe('BANK_NAME_POLICY_MISMATCH')

    // Staff cannot set non-compliant account as primary without override reason
    const steppedAdmin = await newSteppedUpSession(staffAdmin.id)
    signIn({ ...staffAdmin, role: UserRole.ADMIN }, steppedAdmin.id)
    const staffSetBlocked = await setPrimaryBankAccountAction(member.id, nonCompliantSecondary.id)
    expect(staffSetBlocked.success).toBe(false)
    expect(staffSetBlocked.code).toBe('BANK_NAME_POLICY_MISMATCH')

    // Member submits BANK_DETAILS change to a mismatched account -> reviewer must override with reason + step-up
    signIn({ ...member, role: UserRole.USER })
    const detailsReq = await requestBankDetailsChangeAction(nonCompliantSecondary.id, {
      bankCode: '058',
      accountNumber: mismatchEditAcc,
    })
    expect(detailsReq.success).toBe(true)
    expect(detailsReq.data?.changeType).toBe(ProfileChangeType.BANK_DETAILS)

    // Admin tries approving without override reason -> refused
    signIn({ ...staffAdmin, role: UserRole.ADMIN }, steppedAdmin.id)
    const approveBlocked = await approveProfileChangeRequestAction(detailsReq.data!.id)
    expect(approveBlocked.success).toBe(false)
    expect(approveBlocked.code).toBe('BANK_NAME_POLICY_MISMATCH')

    // Admin approves with >= 10 char override reason + step-up -> succeeds and marks account overridden
    const approveOk = await approveProfileChangeRequestAction(detailsReq.data!.id, {
      nameOverrideReason: 'Verified supporting marriage certificate and bank letter.',
    })
    expect(approveOk.success).toBe(true)

    const updatedAccount = await prisma.bankAccount.findUnique({
      where: { id: nonCompliantSecondary.id },
    })
    expect(updatedAccount?.accountName).toBe('ANOTHER UNRELATED NAME')
    expect(updatedAccount?.nameCheckOverrideAt).not.toBeNull()
    expect(updatedAccount?.nameCheckOverrideBy).toBe(staffAdmin.id)
  })

  it('5. tightening policy blocks immediately, notifies affected members once, blocks unapproved withdrawals, and still pays already-approved withdrawals', async () => {
    // Member A: 3-name member with 2-name primary account (valid under PARTIAL, fails STRICT)
    const affectedMember = await createFullMember('affected', 'Tunde James Rabiu')
    const affectedAccNum = nextAcc('7')
    const affectedBank = await prisma.bankAccount.create({
      data: {
        userId: affectedMember.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: affectedAccNum,
        accountName: 'RABIU TUNDE',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })

    // Member B: exact 3-name match (unaffected by tightening PARTIAL -> STRICT)
    const unaffectedMember = await createFullMember('unaffected', 'Amina Zainab Bello')
    await prisma.bankAccount.create({
      data: {
        userId: unaffectedMember.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: nextAcc('7'),
        accountName: 'BELLO AMINA ZAINAB',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })

    // Under PARTIAL: affectedMember is complete and eligible
    const beforeReport = await getProfileCompletion(affectedMember.id)
    expect(beforeReport.isComplete).toBe(true)
    expect(beforeReport.primaryBankNameMismatch).toBe(false)
    expect(beforeReport.productEligibility.LOAN.eligible).toBe(true)

    // Fund wallet & request two withdrawals under PARTIAL; approve w1, leave w2 REQUESTED
    await fundMemberWallet(affectedMember.id, 20000, 'tighten')
    const w1 = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, {
        memberId: affectedMember.id,
        amount: 5000,
        bankAccountId: affectedBank.id,
        idempotencyKey: `${prefix}:w1`,
      }),
    )
    const w2 = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, {
        memberId: affectedMember.id,
        amount: 4000,
        bankAccountId: affectedBank.id,
        idempotencyKey: `${prefix}:w2`,
      }),
    )

    // Disputes audit metadata on request: policy + match result, NO full account number
    const reqAudit = await prisma.auditEvent.findFirst({
      where: { action: AuditAction.WALLET_WITHDRAWAL_REQUESTED, entityId: w1.id },
    })
    const reqMeta = reqAudit?.metadata as Record<string, unknown>
    expect(reqMeta.bankNamePolicy).toBe('PARTIAL')
    expect(reqMeta.bankNameMatch).toBe(true)
    expect(reqMeta.bankNamePolicyOverridden).toBe(false)
    expect(JSON.stringify(reqMeta)).not.toContain(affectedAccNum)

    const approverActor: StaffActor = {
      id: staffAdmin.id,
      email: staffAdmin.email,
      name: staffAdmin.name,
      role: UserRole.ADMIN,
      sessionVersion: 0,
      permissions: [AdminPermission.WALLET_WITHDRAWALS_REVIEW],
    }
    const payerActor: StaffActor = {
      id: secondStaffAdmin.id,
      email: secondStaffAdmin.email,
      name: secondStaffAdmin.name,
      role: UserRole.ADMIN,
      sessionVersion: 0,
      permissions: [AdminPermission.WALLET_WITHDRAWALS_REVIEW],
    }

    await prisma.$transaction((tx) =>
      approveWalletWithdrawal(tx, { withdrawalId: w1.id, actor: approverActor }),
    )

    // Owner tightens bankNamePolicy PARTIAL -> STRICT
    const ownerSession = await newSteppedUpSession(owner.id)
    signIn({ ...owner, role: UserRole.OWNER }, ownerSession.id)
    const tightenRes = await updateSocietySettingsAction([
      { key: 'bankNamePolicy', value: 'STRICT' },
    ])
    expect(tightenRes.success).toBe(true)
    expect(tightenRes.data?.bankPolicyAffectedCount).toBeGreaterThanOrEqual(1)

    // Affected member gets IN_APP + EMAIL BANK_POLICY_CHANGED notification; unaffected does not
    const affectedNotices = await prisma.notification.findMany({
      where: {
        recipientId: affectedMember.id,
        type: NotificationEventType.BANK_POLICY_CHANGED,
      },
    })
    expect(affectedNotices.map((n) => n.channel).sort()).toEqual([
      NotificationChannel.EMAIL,
      NotificationChannel.IN_APP,
    ])
    expect(affectedNotices[0]?.body).toMatch(/Update your bank account or make a matching account primary/i)

    const unaffectedNotices = await prisma.notification.count({
      where: {
        recipientId: unaffectedMember.id,
        type: NotificationEventType.BANK_POLICY_CHANGED,
      },
    })
    expect(unaffectedNotices).toBe(0)

    // Toggling back to PARTIAL and tightening again to STRICT must NOT duplicate notifications
    await updateSocietySettingsAction([{ key: 'bankNamePolicy', value: 'PARTIAL' }])
    await updateSocietySettingsAction([{ key: 'bankNamePolicy', value: 'STRICT' }])
    const noticesAfterToggle = await prisma.notification.count({
      where: {
        recipientId: affectedMember.id,
        type: NotificationEventType.BANK_POLICY_CHANGED,
      },
    })
    expect(noticesAfterToggle).toBe(2) // still exactly 1 IN_APP + 1 EMAIL

    // No grace period: getProfileCompletion immediately treats primary bank account as missing
    const afterReport = await getProfileCompletion(affectedMember.id)
    expect(afterReport.isComplete).toBe(false)
    expect(afterReport.primaryBankNameMismatch).toBe(true)
    expect(afterReport.missingSections).toContain('Bank Account')
    expect(afterReport.productEligibility.SAVINGS.eligible).toBe(false)
    expect(afterReport.productEligibility.LOAN.eligible).toBe(false)
    expect(afterReport.productEligibility.EAJO.eligible).toBe(false)

    // New wallet withdrawal request is immediately blocked
    await expect(
      prisma.$transaction((tx) =>
        requestWalletWithdrawal(tx, {
          memberId: affectedMember.id,
          amount: 2000,
          bankAccountId: affectedBank.id,
          idempotencyKey: `${prefix}:w3`,
        }),
      ),
    ).rejects.toMatchObject({ code: 'BANK_NAME_POLICY_MISMATCH' })

    // Requested (unapproved) withdrawal w2 is blocked at approval time
    await expect(
      prisma.$transaction((tx) =>
        approveWalletWithdrawal(tx, { withdrawalId: w2.id, actor: approverActor }),
      ),
    ).rejects.toMatchObject({ code: 'BANK_NAME_POLICY_MISMATCH' })

    // Already-approved withdrawal w1 IS STILL PAID to its snapshotted account (owner decision 2026-12-08)
    const evidence = await prisma.storedFile.create({
      data: {
        uploadedById: payerActor.id,
        publicId: `${prefix}/evidence/w1`,
        secureUrl: `https://example.test/${prefix}/transfer.pdf`,
        purpose: 'receipts',
        resourceType: 'raw',
        format: 'pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
      },
    })
    const paid = await prisma.$transaction((tx) =>
      recordWalletWithdrawalPaid(tx, {
        withdrawalId: w1.id,
        actor: payerActor,
        valueDate: lagosToday(),
        bankReference: `UF09-REF-${prefix}`,
        evidenceFileId: evidence.id,
      }),
    )
    expect(paid.withdrawal.status).toBe(WalletWithdrawalStatus.PAID)
    expect(paid.withdrawal.accountNumber).toBe(affectedAccNum)

    // Staff overrides the existing account -> member immediately becomes compliant & w2 can be approved
    const steppedAdmin = await newSteppedUpSession(staffAdmin.id)
    signIn({ ...staffAdmin, role: UserRole.ADMIN }, steppedAdmin.id)
    const overrideRes = await overrideBankAccountNamePolicyAction(
      affectedMember.id,
      affectedBank.id,
      'Verified NIN and bank statement confirm middle name omitted by bank.',
    )
    expect(overrideRes.success).toBe(true)

    const restoredReport = await getProfileCompletion(affectedMember.id)
    expect(restoredReport.isComplete).toBe(true)
    expect(restoredReport.primaryBankNameMismatch).toBe(false)

    const w2Approved = await prisma.$transaction((tx) =>
      approveWalletWithdrawal(tx, { withdrawalId: w2.id, actor: approverActor }),
    )
    expect(w2Approved.withdrawal.status).toBe(WalletWithdrawalStatus.APPROVED)

    // Restore PARTIAL for subsequent tests
    signIn({ ...owner, role: UserRole.OWNER }, ownerSession.id)
    await updateSocietySettingsAction([{ key: 'bankNamePolicy', value: 'PARTIAL' }])
  })

  it('6. daily job tells members whose existing primary account fails the policy, once; overridden accounts are left alone (UF-09 review)', async () => {
    // Accounts accepted before UF-09 (looser matching, registration without a name check, staff
    // adds without an override) are blocked on deploy; the job is how those members find out.
    const legacy = await createFullMember('legacy', 'Funmilayo Grace Adeyemi')
    const legacyBank = await prisma.bankAccount.create({
      data: {
        userId: legacy.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: nextAcc('7'),
        accountName: 'ADEYEMI ENTERPRISES',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })
    const overridden = await createFullMember('legacy-ov', 'Chinedu Paul Okafor')
    await prisma.bankAccount.create({
      data: {
        userId: overridden.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: nextAcc('7'),
        accountName: 'OKAFOR STORES',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
        nameCheckOverrideAt: new Date(),
        nameCheckOverrideBy: staffAdmin.id,
        nameCheckOverrideReason: 'Business account checked against CAC documents.',
      },
    })
    const matching = await createFullMember('legacy-ok', 'Ibrahim Musa Bello')
    await prisma.bankAccount.create({
      data: {
        userId: matching.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: nextAcc('7'),
        accountName: 'BELLO IBRAHIM',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })
    const memberIds = [legacy.id, overridden.id, matching.id]
    const notices = (userId: string) =>
      prisma.notification.findMany({
        where: { recipientId: userId, type: NotificationEventType.BANK_POLICY_CHANGED },
        select: { channel: true, dedupeKey: true, body: true },
      })

    expect((await getProfileCompletion(legacy.id)).primaryBankNameMismatch).toBe(true)

    const first = await runBankNamePolicyComplianceJob({ memberIds })
    expect(first).toMatchObject({ policy: 'PARTIAL', failing: 1, notified: 1 })
    const legacyNotices = await notices(legacy.id)
    expect(legacyNotices.map((n) => n.channel).sort()).toEqual([
      NotificationChannel.EMAIL,
      NotificationChannel.IN_APP,
    ])
    expect(legacyNotices[0]?.dedupeKey).toBe(bankNamePolicyDedupeKey('PARTIAL', legacyBank.id))
    expect(legacyNotices[0]?.body).toMatch(/make a matching account primary/i)
    expect(await notices(overridden.id)).toHaveLength(0)
    expect(await notices(matching.id)).toHaveLength(0)

    // Re-running (next day, or a forced re-run) tells nobody again.
    const again = await runBankNamePolicyComplianceJob({ memberIds })
    expect(again).toMatchObject({ failing: 1, notified: 0 })
    expect(await notices(legacy.id)).toHaveLength(2)

    // Under RELAXED nobody fails, so nobody is told.
    expect(await findMembersFailingBankNamePolicy(prisma, 'RELAXED', { memberIds })).toEqual([])

    // The job is registered in the daily set.
    expect(JOBS.find((j) => j.name === 'bank-name-policy-compliance')?.cadence).toBe('daily')
  })

  it('7. a notification problem never rolls back the owner tightening the policy (UF-09 review)', async () => {
    const member = await createFullMember('safe', 'Yetunde Bisi Coker')
    await prisma.bankAccount.create({
      data: {
        userId: member.id,
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: nextAcc('8'),
        accountName: 'COKER YETUNDE',
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })

    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await prisma.$transaction(async (tx) => {
        // A real database error inside the transaction (not a thrown JS error): without the savepoint
        // it would abort the whole transaction, setting change included.
        vi.spyOn(tx.notification, 'createManyAndReturn').mockImplementation((async () => {
          await tx.$executeRawUnsafe('SELECT 1/0')
          return []
        }) as never)
        await setSocietySettingInTx(tx, 'bankNamePolicy', 'STRICT', owner.id)
        const affected = await notifyMembersAffectedByBankPolicyTightening(tx, {
          previousPolicy: 'PARTIAL',
          nextPolicy: 'STRICT',
          actorId: owner.id,
        })
        expect(affected).toContain(member.id)
      })
      expect(await getSocietySetting('bankNamePolicy')).toBe('STRICT')
    } finally {
      errorLog.mockRestore()
      await prisma.$transaction((tx) => setSocietySettingInTx(tx, 'bankNamePolicy', 'PARTIAL', owner.id))
    }
  })
})
