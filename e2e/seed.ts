/**
 * Test-friendly, idempotent E2E fixture seed (P5-02).
 *
 * Strictly refuses any non-local or non-"test" database via `assertIsolatedTestDatabase()`.
 * Every financial balance, savings deposit, wallet top-up, and disbursed loan is created
 * through the real application services so `pnpm invariants:check` holds with 0 violations.
 */
import 'dotenv/config'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationTargetType,
  EAjoDuration,
  EAjoFrequency,
  EAjoStatus,
  Gender,
  MembershipStatus,
  PenaltyCapType,
  Relationship,
  SavingsType,
  SubmissionPurpose,
  UserRole,
} from '@/generated/prisma/enums'
import { assertIsolatedTestDatabase } from '@/tests/support/test-db'
import { encryptMfaSecret } from '@/lib/authz/crypto'
import { generateBackupCodes } from '@/lib/authz/mfa'
import type { StaffActor } from '@/lib/authz/guards'
import { DEFAULT_SOCIETY_SETTINGS } from '@/lib/services/society-settings.service'
import { createEAjoSlotPolicies } from '@/lib/services/rate-policy.service'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { formatSavingsProductRatesDisplay } from '@/lib/domain/rate-policy'
import { submitSavingsDeposit, subscribeToSavingsPlan } from '@/lib/services/savings.service'
import { confirmPaymentSubmission, createPaymentSubmission } from '@/lib/services/payments.service'
import { decideGuarantorRequest } from '@/lib/services/guarantees.service'
import { applyForLoan, approveLoan, disburseLoan, respondToLoanOffer } from '@/lib/services/loans.service'
import { E2E_MEMBERS, E2E_PASSWORD, E2E_PRODUCTS, E2E_STAFF } from './support/constants'

const ALL_ADMIN_PERMISSIONS = Object.values(AdminPermission)

let seedSeq = 0
function nextSeedRef(tag: string) {
  seedSeq += 1
  return `E2E-SEED-${tag}-${Date.now()}-${seedSeq}`
}

async function createSeedFile(uploadedById: string, purpose: 'receipts' | 'passport-photos' = 'receipts') {
  seedSeq += 1
  const file = await prisma.storedFile.create({
    data: {
      publicId: `crystal-kairos/${purpose}/e2e-seed-${Date.now()}-${seedSeq}`,
      secureUrl: `http://127.0.0.1:4010/cloudinary/files/e2e-seed-${seedSeq}`,
      purpose,
      resourceType: purpose === 'passport-photos' ? 'image' : 'raw',
      deliveryType: 'authenticated',
      format: purpose === 'passport-photos' ? 'png' : 'pdf',
      contentType: purpose === 'passport-photos' ? 'image/png' : 'application/pdf',
      sizeBytes: 256,
      originalFilename: purpose === 'passport-photos' ? 'passport.png' : 'receipt.pdf',
      uploadedById,
      ownerUserId: uploadedById,
    },
  })
  return file
}

async function upsertStaffUser(params: {
  email: string
  name: string
  username: string
  role: UserRole
  passwordHash: string
  totpSecret?: string
  permissions: AdminPermission[]
  ownerId?: string
}) {
  const email = params.email.toLowerCase()
  const mfaData = params.totpSecret
    ? {
        mfaEnabled: true,
        mfaSecret: encryptMfaSecret(params.totpSecret),
        mfaBackupCodes: generateBackupCodes(10).hashedCodes as unknown as Prisma.InputJsonValue,
        mfaEnrolledAt: new Date(),
        mfaLastTotpStep: null,
      }
    : {
        mfaEnabled: false,
        mfaSecret: null,
        mfaBackupCodes: Prisma.DbNull,
        mfaEnrolledAt: null,
        mfaLastTotpStep: null,
      }

  let user = await prisma.user.findUnique({ where: { email } })

  // Preserve the single-OWNER invariant: if `pnpm db:seed` already created an OWNER, update it
  // in place so the database never has two OWNER accounts.
  if (!user && params.role === UserRole.OWNER) {
    const existingOwner = await prisma.user.findFirst({ where: { role: UserRole.OWNER } })
    if (existingOwner) {
      user = await prisma.user.update({
        where: { id: existingOwner.id },
        data: {
          email,
          name: params.name,
          username: params.username,
          passwordHash: params.passwordHash,
          hasSetPassword: true,
          isActive: true,
          lockedUntil: null,
          lockoutCount: 0,
          ...mfaData,
        },
      })
    }
  }

  if (!user) {
    user = await prisma.user.create({
      data: {
        email,
        name: params.name,
        username: params.username,
        role: params.role,
        passwordHash: params.passwordHash,
        hasSetPassword: true,
        isActive: true,
        sessionVersion: 1,
        ...mfaData,
      },
    })
  } else {
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        name: params.name,
        role: params.role,
        passwordHash: params.passwordHash,
        hasSetPassword: true,
        isActive: true,
        lockedUntil: null,
        lockoutCount: 0,
        ...mfaData,
      },
    })
  }

  if (params.role === UserRole.ADMIN && params.ownerId) {
    await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: user.id } })
    if (params.permissions.length > 0) {
      await prisma.adminPermissionGrant.createMany({
        data: params.permissions.map((permission) => ({
          adminUserId: user.id,
          permission,
          grantedById: params.ownerId!,
        })),
        skipDuplicates: true,
      })
    }
  }

  return user
}

function toStaffActor(user: { id: string; email: string; name: string; role: UserRole; sessionVersion: number }): StaffActor {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    sessionVersion: user.sessionVersion,
    permissions: ALL_ADMIN_PERMISSIONS,
  } as unknown as StaffActor
}

async function upsertMemberUser(params: {
  email: string
  name: string
  username: string
  phone: string
  passwordHash: string
  membershipStatus: MembershipStatus
  membershipNumber?: string
  completeProfile: boolean
  accountNumber?: string
}) {
  const email = params.email.toLowerCase()
  let user = await prisma.user.findUnique({ where: { email } })

  if (!user) {
    user = await prisma.user.create({
      data: {
        email,
        name: params.name,
        username: params.username,
        role: UserRole.USER,
        passwordHash: params.passwordHash,
        hasSetPassword: true,
        isActive: true,
        sessionVersion: 1,
      },
    })
  } else {
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        name: params.name,
        passwordHash: params.passwordHash,
        hasSetPassword: true,
        isActive: true,
        lockedUntil: null,
        lockoutCount: 0,
      },
    })
  }

  // Membership
  const existingMembership = await prisma.membership.findUnique({ where: { userId: user.id } })
  if (!existingMembership) {
    await prisma.membership.create({
      data: {
        userId: user.id,
        status: params.membershipStatus,
        membershipNumber: params.membershipNumber ?? null,
        approvedAt: params.membershipStatus === MembershipStatus.APPROVED ? new Date() : null,
      },
    })
  }

  // Personal info
  await prisma.userInfo.upsert({
    where: { userId: user.id },
    update: {},
    create: {
      userId: user.id,
      phoneNumber: params.phone,
      gender: Gender.MALE,
      address: '12 Cooperative Way, Victoria Island, Lagos',
      dateOfBirth: new Date('1992-05-15T00:00:00.000Z'),
      occupation: 'Software Engineer',
    },
  })

  if (params.completeProfile) {
    // Bank account
    if (params.accountNumber) {
      const existingBank = await prisma.bankAccount.findFirst({ where: { userId: user.id } })
      if (!existingBank) {
        await prisma.bankAccount.create({
          data: {
            userId: user.id,
            bankName: 'Access Bank',
            bankCode: '044',
            accountNumber: params.accountNumber,
            accountName: params.name,
            isPrimary: true,
            isVerified: true,
            verifiedAt: new Date(),
          },
        })
      }
    }

    // Next of Kin
    await prisma.nextOfKin.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        name: `${params.name} Kin`,
        relationship: Relationship.SPOUSE,
        phoneNumber: params.phone.replace(/\d$/, '9'),
        occupation: 'Teacher',
        address: '14 Unity Crescent, Ikeja, Lagos',
        bankName: 'Access Bank',
        accountNumber: '0999888777',
        accountName: `${params.name} Kin`,
      },
    })

    // Passport photo
    if (!user.photoUrl) {
      const photoFile = await createSeedFile(user.id, 'passport-photos')
      user = await prisma.user.update({
        where: { id: user.id },
        data: { photoUrl: `/api/files/${photoFile.id}` },
      })
    }
  }

  return user
}

async function ensureFundedSavings(params: {
  memberId: string
  productId: string
  amount: number
  durationMonths: number
  valueDate: string
  confirmedById: string
}) {
  const existing = await prisma.savings.findFirst({
    where: { userId: params.memberId, productId: params.productId },
  })
  if (existing && existing.status === 'ACTIVE') return existing

  const today = lagosToday()
  const plan =
    existing ??
    (await subscribeToSavingsPlan({
      memberId: params.memberId,
      productId: params.productId,
      durationMonths: params.durationMonths,
    }))
  const receiptFile = await createSeedFile(params.memberId, 'receipts')
  const { submission } = await submitSavingsDeposit({
    memberId: params.memberId,
    savingsId: plan.id,
    amount: params.amount,
    paidOn: today,
    bankReference: nextSeedRef('SAV'),
    receiptFileId: receiptFile.id,
  })
  await confirmPaymentSubmission({
    submissionId: submission.id,
    confirmedById: params.confirmedById,
    valueDate: params.valueDate,
    ...(params.valueDate !== today
      ? { valueDateChangeReason: 'Bank statement shows the credit on this date' }
      : {}),
  })
  return prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })
}

async function ensureWalletTopUp(params: {
  memberId: string
  amount: number
  valueDate: string
  confirmedById: string
}) {
  const existing = await prisma.payment.findFirst({
    where: { memberId: params.memberId, source: 'RECEIPT', status: 'CONFIRMED', submission: { purpose: SubmissionPurpose.WALLET_TOPUP } },
  })
  if (existing) return existing

  const today = lagosToday()
  const receiptFile = await createSeedFile(params.memberId, 'receipts')
  const { submission } = await createPaymentSubmission({
    memberId: params.memberId,
    claimedAmount: params.amount,
    paidOn: today,
    purpose: SubmissionPurpose.WALLET_TOPUP,
    bankReference: nextSeedRef('WAL'),
    receiptFileId: receiptFile.id,
    targets: [{ targetType: AllocationTargetType.WALLET, targetId: params.memberId, requestedAmount: params.amount }],
  })
  const { payment } = await confirmPaymentSubmission({
    submissionId: submission.id,
    confirmedById: params.confirmedById,
    valueDate: params.valueDate,
    ...(params.valueDate !== today
      ? { valueDateChangeReason: 'Bank statement shows the credit on this date' }
      : {}),
  })
  return payment
}

export async function seedE2E() {
  assertIsolatedTestDatabase()

  const passwordHash = await bcrypt.hash(E2E_PASSWORD, 10)
  const today = lagosToday()

  // 1. Staff accounts (D-15: zero memberships, savings, loans, e-ajo)
  const owner = await upsertStaffUser({
    ...E2E_STAFF.owner,
    role: UserRole.OWNER,
    passwordHash,
    permissions: [],
  })
  const admin1 = await upsertStaffUser({
    ...E2E_STAFF.admin1,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: ALL_ADMIN_PERMISSIONS,
    ownerId: owner.id,
  })
  const admin2 = await upsertStaffUser({
    ...E2E_STAFF.admin2,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: ALL_ADMIN_PERMISSIONS,
    ownerId: owner.id,
  })
  await upsertStaffUser({
    ...E2E_STAFF.adminNoMfa,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: [AdminPermission.MEMBERS_READ],
    ownerId: owner.id,
  })
  await upsertStaffUser({
    ...E2E_STAFF.adminLockout,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: [AdminPermission.MEMBERS_READ],
    ownerId: owner.id,
  })
  await upsertStaffUser({
    ...E2E_STAFF.adminNoPerm,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: [],
    ownerId: owner.id,
  })
  await upsertStaffUser({
    ...E2E_STAFF.adminScoped,
    role: UserRole.ADMIN,
    passwordHash,
    permissions: [],
    ownerId: owner.id,
  })

  // 2. Society settings
  for (const [key, value] of Object.entries(DEFAULT_SOCIETY_SETTINGS)) {
    await prisma.societySetting.upsert({
      where: { key },
      update: {},
      create: { key, value: value as Prisma.InputJsonValue, updatedBy: owner.id },
    })
  }

  // 3. Active receiving society bank account (needed so members see payment instructions)
  const activeSocietyBank = await prisma.societyBankAccount.findFirst({ where: { isActive: true } })
  if (!activeSocietyBank) {
    await prisma.societyBankAccount.create({
      data: {
        bankName: 'Access Bank',
        bankCode: '044',
        accountNumber: '0099887766',
        accountName: 'Crystal Kairos Cooperative Society',
        isActive: true,
        createdById: owner.id,
      },
    })
  }

  // 4. Loan term rates (1..12 months)
  const effectiveFrom = new Date(`${formatDateOnly(addDays(today, -90))}T00:00:00.000Z`)
  for (let months = 1; months <= 12; months++) {
    const exists = await prisma.loanTermRate.findFirst({ where: { durationMonths: months, effectiveTo: null } })
    if (!exists) {
      await prisma.loanTermRate.create({
        data: {
          durationMonths: months,
          monthlyInterestPercent: new Prisma.Decimal(months <= 3 ? '5' : months <= 6 ? '4.5' : '4'),
          latePenaltyDailyPercent: new Prisma.Decimal('0.5'),
          penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
          penaltyCapValue: new Prisma.Decimal('10'),
          version: 1,
          effectiveFrom,
          createdById: owner.id,
        },
      })
    }
  }

  // 5. Savings products (REGULAR & STAGGERED)
  let regularProduct = await prisma.savingsProduct.findFirst({
    where: { title: E2E_PRODUCTS.regularSavingsTitle },
  })
  if (!regularProduct) {
    const termRates = [3, 6, 12].map((durationMonths) => ({
      durationMonths,
      ratePercent: new Prisma.Decimal(durationMonths),
    }))
    regularProduct = await prisma.savingsProduct.create({
      data: {
        type: SavingsType.REGULAR,
        title: E2E_PRODUCTS.regularSavingsTitle,
        description: 'Fixed periodic savings plan for E2E testing.',
        rates: formatSavingsProductRatesDisplay(termRates),
        icon: 'PiggyBank',
        isActive: true,
        createdBy: owner.id,
        termRates: {
          create: termRates.map(({ durationMonths, ratePercent }) => ({
            durationMonths,
            ratePercent,
            version: 1,
            isActive: true,
            effectiveFrom,
            createdById: owner.id,
          })),
        },
      },
    })
  }

  let staggeredProduct = await prisma.savingsProduct.findFirst({
    where: { title: E2E_PRODUCTS.staggeredSavingsTitle },
  })
  if (!staggeredProduct) {
    const termRates = [6, 12].map((durationMonths) => ({
      durationMonths,
      ratePercent: new Prisma.Decimal('10'),
    }))
    staggeredProduct = await prisma.savingsProduct.create({
      data: {
        type: SavingsType.STAGGERED,
        title: E2E_PRODUCTS.staggeredSavingsTitle,
        description: 'Flexible staggered savings plan for E2E testing.',
        rates: formatSavingsProductRatesDisplay(termRates),
        icon: 'Wallet',
        isActive: true,
        createdBy: owner.id,
        termRates: {
          create: termRates.map(({ durationMonths, ratePercent }) => ({
            durationMonths,
            ratePercent,
            version: 1,
            isActive: true,
            effectiveFrom,
            createdById: owner.id,
          })),
        },
      },
    })
  }

  // 6. E-ajo group (PENDING, 4 slots)
  const existingGroup = await prisma.eAjoGroup.findFirst({
    where: { title: E2E_PRODUCTS.eajoGroupTitle },
  })
  if (!existingGroup) {
    await prisma.$transaction(async (tx) => {
      const group = await tx.eAjoGroup.create({
        data: {
          title: E2E_PRODUCTS.eajoGroupTitle,
          description: 'Four-month e-ajo group for E2E slot & early payout testing.',
          contributionAmount: new Prisma.Decimal('10000'),
          frequency: EAjoFrequency.MONTHLY,
          duration: EAjoDuration.FOUR_MONTHS,
          durationMonths: 4,
          contributionFrequency: 'MONTHLY',
          totalSlots: 4,
          filledSlots: 0,
          latePenaltyDailyPercent: new Prisma.Decimal('0.5'),
          penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
          penaltyCapValue: new Prisma.Decimal('10'),
          maxMembersPerSlot: 1,
          status: EAjoStatus.PENDING,
          createdBy: owner.id,
        },
      })
      await createEAjoSlotPolicies(tx, {
        groupId: group.id,
        totalSlots: 4,
        slotPolicies: [
          { slotNumber: 1, earlySlotPenaltyPercent: 6 },
          { slotNumber: 2, earlySlotPenaltyPercent: 4 },
          { slotNumber: 3, earlySlotPenaltyPercent: 2 },
          { slotNumber: 4, earlySlotPenaltyPercent: 0 },
        ],
        createdById: owner.id,
      })
    })
  }

  // 7. Members
  await upsertMemberUser({
    ...E2E_MEMBERS.pending,
    passwordHash,
    membershipStatus: MembershipStatus.PENDING,
    completeProfile: false,
  })
  await upsertMemberUser({
    ...E2E_MEMBERS.profile,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0002',
    completeProfile: false,
  })
  await upsertMemberUser({
    ...E2E_MEMBERS.savings,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0003',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.savings.accountNumber,
  })
  const receiptMember = await upsertMemberUser({
    ...E2E_MEMBERS.receipt,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0004',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.receipt.accountNumber,
  })
  const borrower = await upsertMemberUser({
    ...E2E_MEMBERS.borrower,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0005',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.borrower.accountNumber,
  })
  const guarantor = await upsertMemberUser({
    ...E2E_MEMBERS.guarantor,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0006',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.guarantor.accountNumber,
  })
  await upsertMemberUser({
    ...E2E_MEMBERS.eajoMember,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0007',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.eajoMember.accountNumber,
  })
  const eajoGuarantor = await upsertMemberUser({
    ...E2E_MEMBERS.eajoGuarantor,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0008',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.eajoGuarantor.accountNumber,
  })
  const walletMember = await upsertMemberUser({
    ...E2E_MEMBERS.wallet,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0009',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.wallet.accountNumber,
  })
  const recoveryDebtor = await upsertMemberUser({
    ...E2E_MEMBERS.recoveryDebtor,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0010',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.recoveryDebtor.accountNumber,
  })
  const recoveryGuarantor = await upsertMemberUser({
    ...E2E_MEMBERS.recoveryGuarantor,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0011',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.recoveryGuarantor.accountNumber,
  })
  const settlementMember = await upsertMemberUser({
    ...E2E_MEMBERS.settlement,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0012',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.settlement.accountNumber,
  })
  await upsertMemberUser({
    ...E2E_MEMBERS.policyMember,
    passwordHash,
    membershipStatus: MembershipStatus.APPROVED,
    membershipNumber: 'CK-E2E-0013',
    completeProfile: true,
    accountNumber: E2E_MEMBERS.policyMember.accountNumber,
  })

  // 8. Financial fixtures created strictly through real domain services
  const backDate60 = formatDateOnly(addDays(today, -60))
  const backDate50 = formatDateOnly(addDays(today, -50))

  // Receipt member: active staggered savings plan so subsequent deposits can be rejected/re-uploaded/reversed
  await ensureFundedSavings({
    memberId: receiptMember.id,
    productId: staggeredProduct.id,
    amount: 20000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })

  // Loan borrower & guarantor: funded savings + borrower wallet (enough to settle revised ₦80k loan early)
  await ensureFundedSavings({
    memberId: borrower.id,
    productId: staggeredProduct.id,
    amount: 200000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })
  await ensureWalletTopUp({
    memberId: borrower.id,
    amount: 150000,
    valueDate: today,
    confirmedById: admin1.id,
  })
  await ensureFundedSavings({
    memberId: guarantor.id,
    productId: staggeredProduct.id,
    amount: 400000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })

  // E-ajo guarantor: funded savings for guarantee capacity
  await ensureFundedSavings({
    memberId: eajoGuarantor.id,
    productId: staggeredProduct.id,
    amount: 300000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })

  // Wallet member: active savings + ₦80,000 wallet balance
  await ensureFundedSavings({
    memberId: walletMember.id,
    productId: staggeredProduct.id,
    amount: 30000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })
  await ensureWalletTopUp({
    memberId: walletMember.id,
    amount: 80000,
    valueDate: today,
    confirmedById: admin1.id,
  })

  // Recovery debtor & guarantor: savings + wallet + back-dated disbursed loan (Instalment 1 due 20 days ago -> > 15d overdue)
  await ensureFundedSavings({
    memberId: recoveryDebtor.id,
    productId: staggeredProduct.id,
    amount: 100000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })
  await ensureWalletTopUp({
    memberId: recoveryDebtor.id,
    amount: 15000,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })
  await ensureFundedSavings({
    memberId: recoveryGuarantor.id,
    productId: staggeredProduct.id,
    amount: 200000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })

  const existingRecoveryLoan = await prisma.loan.findFirst({ where: { userId: recoveryDebtor.id } })
  if (!existingRecoveryLoan) {
    const { loan, reservation } = await applyForLoan({
      memberId: recoveryDebtor.id,
      requestedAmount: 60000,
      termMonths: 3,
      purpose: 'E2E overdue loan for recovery journey',
      guarantorId: recoveryGuarantor.id,
    })
    await prisma.$transaction((tx) =>
      decideGuarantorRequest(tx, {
        reservationId: reservation.id,
        guarantorId: recoveryGuarantor.id,
        decision: 'ACCEPT',
      }),
    )
    await approveLoan({ loanId: loan.id, actor: toStaffActor(admin1), approvedAmount: 60000 })
    await prisma.loan.update({
      where: { id: loan.id },
      data: { approvedAt: new Date(`${backDate50}T08:00:00+01:00`) },
    })
    await respondToLoanOffer({ loanId: loan.id, memberId: recoveryDebtor.id, decision: 'ACCEPT' })
    const dsbFile = await createSeedFile(admin2.id, 'receipts')
    await disburseLoan({
      loanId: loan.id,
      actor: toStaffActor(admin2),
      amount: 60000,
      valueDate: backDate50,
      bankReference: nextSeedRef('RECDSB'),
      evidenceFileId: dsbFile.id,
    })
  }

  // Settlement member: funded savings + wallet, zero active loans
  await ensureFundedSavings({
    memberId: settlementMember.id,
    productId: staggeredProduct.id,
    amount: 50000,
    durationMonths: 12,
    valueDate: backDate60,
    confirmedById: admin1.id,
  })
  await ensureWalletTopUp({
    memberId: settlementMember.id,
    amount: 25000,
    valueDate: today,
    confirmedById: admin1.id,
  })

  console.log('[e2e-seed] E2E database fixtures ready.')
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('e2e/seed.ts')

if (isDirectExecution) {
  seedE2E()
    .then(() => prisma.$disconnect())
    .catch(async (err) => {
      console.error('[e2e-seed] failed:', err)
      await prisma.$disconnect()
      process.exit(1)
    })
}
