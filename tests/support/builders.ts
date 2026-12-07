/**
 * P5-01 test factories. Every row is created through the real services wherever a service
 * exists (subscription, receipt submission and confirmation, loan application → guarantor
 * consent → approval → acceptance → disbursement, e-ajo join → consent → approval → activation),
 * so the invariants are checked against data the application itself produced. Rows are namespaced
 * by a per-file prefix; nothing outside the suite's own rows is changed or deleted.
 *
 * Suites that use the loan/e-ajo builders mock the global rate policy and the profile gate
 * (see `tests/support/mocks.ts`).
 */
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationTargetType,
  EAjoDuration,
  EAjoFrequency,
  EAjoStatus,
  PenaltyCapType,
  SavingsType,
  SubmissionPurpose,
  UserRole,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { setSavingsProductTermRates } from '@/lib/services/rate-policy.service'
import { submitSavingsDeposit, subscribeToSavingsPlan } from '@/lib/services/savings.service'
import { confirmPaymentSubmission, createPaymentSubmission } from '@/lib/services/payments.service'
import { decideGuarantorRequest } from '@/lib/services/guarantees.service'
import { applyForLoan, approveLoan, disburseLoan, respondToLoanOffer } from '@/lib/services/loans.service'
import { activateEAjoGroup, approveEAjoParticipant, joinEAjoGroup } from '@/lib/services/eajo.service'

export const OWNER_ID = '00000000-0000-4000-8000-000000000001'
export const D = (v: Prisma.Decimal | number | string) => new Prisma.Decimal(v)
export const dayOffset = (days: number, from = lagosToday()) => formatDateOnly(addDays(from, days))

export interface Fixture {
  prefix: string
  seq: number
  memberIds: string[]
  staffIds: string[]
}

export function newFixture(tag: string): Fixture {
  return { prefix: `p501-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, seq: 0, memberIds: [], staffIds: [] }
}

export async function ensureOwner() {
  return prisma.user.upsert({
    where: { id: OWNER_ID },
    update: {},
    create: { id: OWNER_ID, email: 'owner@example.test', username: 'test-owner', name: 'Test Owner', role: UserRole.OWNER, mfaEnabled: true },
  })
}

/** An active member with a verified primary bank account (unique number per member). */
export async function createMember(fx: Fixture, tag: string, opts: { bank?: boolean } = {}) {
  fx.seq += 1
  const user = await prisma.user.create({
    data: {
      email: `${fx.prefix}-${tag}-${fx.seq}@example.test`,
      username: `${fx.prefix}-${tag}-${fx.seq}`,
      name: `P501 ${tag} ${fx.seq}`,
      role: UserRole.USER,
      isActive: true,
      sessionVersion: 1,
    },
  })
  fx.memberIds.push(user.id)
  if (opts.bank !== false) {
    await prisma.bankAccount.create({
      data: {
        userId: user.id,
        bankName: 'Test Bank',
        bankCode: '999',
        accountNumber: `${String(Date.now()).slice(-6)}${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`,
        accountName: user.name,
        isPrimary: true,
        isVerified: true,
        verifiedAt: new Date(),
      },
    })
  }
  return user
}

/** An ADMIN with the given grants, as the `StaffActor` the services expect. */
export async function createStaff(fx: Fixture, tag: string, permissions: AdminPermission[]): Promise<StaffActor> {
  fx.seq += 1
  const u = await prisma.user.create({
    data: {
      email: `${fx.prefix}-${tag}-${fx.seq}@example.test`,
      username: `${fx.prefix}-${tag}-${fx.seq}`,
      name: `P501 staff ${tag}`,
      role: UserRole.ADMIN,
      isActive: true,
      mfaEnabled: true,
      sessionVersion: 1,
    },
  })
  fx.staffIds.push(u.id)
  if (permissions.length > 0) {
    await prisma.adminPermissionGrant.createMany({
      data: permissions.map((permission) => ({ adminUserId: u.id, permission, grantedById: OWNER_ID })),
    })
  }
  return { id: u.id, email: u.email, name: u.name, role: UserRole.ADMIN, sessionVersion: 1, permissions } as unknown as StaffActor
}

export function ownerActor(): StaffActor {
  return {
    id: OWNER_ID,
    email: 'owner@example.test',
    name: 'Test Owner',
    role: UserRole.OWNER,
    sessionVersion: 1,
    permissions: Object.values(AdminPermission),
  } as unknown as StaffActor
}

/** A receipt / evidence file record (Cloudinary is never called). */
export async function storedFile(fx: Fixture, uploadedById: string) {
  const f = await prisma.storedFile.create({
    data: {
      publicId: `${fx.prefix}/file-${Math.random().toString(36).slice(2)}`,
      secureUrl: 'https://res.cloudinary.example/file.pdf',
      purpose: 'receipts',
      format: 'pdf',
      contentType: 'application/pdf',
      sizeBytes: 100,
      uploadedById,
    },
  })
  return f.id
}

/** A savings product with 6- and 12-month terms at 12 % for the term. */
export async function createSavingsProduct(fx: Fixture, type: SavingsType = SavingsType.STAGGERED) {
  const p = await prisma.savingsProduct.create({
    data: { type, title: `${fx.prefix} ${type}`, description: 'P5-01 plan', icon: 'PiggyBank', createdBy: OWNER_ID },
  })
  await setSavingsProductTermRates(OWNER_ID, p.id, [
    { durationMonths: 6, ratePercent: 12 },
    { durationMonths: 12, ratePercent: 12 },
  ])
  return p.id
}

/** Member subscribes and pays a first deposit; staff confirm it with `valueDate`. */
export async function openFundedSavings(
  fx: Fixture,
  params: { memberId: string; productId: string; amount: number; valueDate?: string; durationMonths?: number; confirmedById?: string },
) {
  const plan = await subscribeToSavingsPlan({ memberId: params.memberId, productId: params.productId, durationMonths: params.durationMonths ?? 12 })
  const payment = await depositToSavings(fx, { ...params, savingsId: plan.id })
  return { savingsId: plan.id, payment }
}

export async function depositToSavings(
  fx: Fixture,
  params: { memberId: string; savingsId: string; amount: number; valueDate?: string; confirmedById?: string },
) {
  const { submission } = await submitSavingsDeposit({
    memberId: params.memberId,
    savingsId: params.savingsId,
    amount: params.amount,
    paidOn: lagosToday(),
    receiptFileId: await storedFile(fx, params.memberId),
  })
  const res = await confirmPaymentSubmission({
    submissionId: submission.id,
    confirmedById: params.confirmedById ?? OWNER_ID,
    valueDate: params.valueDate ?? lagosToday(),
    valueDateChangeReason: 'Bank statement shows the credit on this date',
  })
  return res.payment
}

export type ReceiptTarget = { targetType: AllocationTargetType; targetId: string; targetPeriodId?: string; requestedAmount: number }

/** Member submits a receipt (nothing is posted yet). */
export async function submitReceipt(
  fx: Fixture,
  params: { memberId: string; amount: number; paidOn?: string; targets: ReceiptTarget[]; purpose?: SubmissionPurpose },
) {
  fx.seq += 1
  const { submission } = await createPaymentSubmission({
    memberId: params.memberId,
    claimedAmount: params.amount,
    paidOn: params.paidOn ?? lagosToday(),
    purpose: params.purpose,
    bankReference: `${fx.prefix}-REF-${fx.seq}`,
    receiptFileId: await storedFile(fx, params.memberId),
    targets: params.targets,
  })
  return submission
}

/** Submit + confirm a receipt; `valueDate` (staff, from the bank statement) defaults to `paidOn`. */
export async function payReceipt(
  fx: Fixture,
  params: {
    memberId: string
    amount: number
    paidOn?: string
    valueDate?: string
    targets: ReceiptTarget[]
    confirmedById?: string
    purpose?: SubmissionPurpose
  },
) {
  const submission = await submitReceipt(fx, params)
  const valueDate = params.valueDate ?? params.paidOn ?? lagosToday()
  const res = await confirmPaymentSubmission({
    submissionId: submission.id,
    confirmedById: params.confirmedById ?? OWNER_ID,
    valueDate,
    ...(valueDate !== (params.paidOn ?? lagosToday()) ? { valueDateChangeReason: 'Bank statement shows the credit on this date' } : {}),
  })
  return res.payment
}

/** Wallet top-up by receipt: the whole amount is excess and goes to the wallet. */
export async function topUpWallet(fx: Fixture, memberId: string, amount: number, paidOn?: string) {
  return payReceipt(fx, {
    memberId,
    amount,
    paidOn,
    purpose: SubmissionPurpose.WALLET_TOPUP,
    targets: [{ targetType: AllocationTargetType.WALLET, targetId: memberId, requestedAmount: amount }],
  })
}

/**
 * A loan disbursed through the real workflow. `disbursedOn` may be in the past: the approval
 * time is moved to that day first (the service refuses a value date before approval), which is
 * how a test reaches overdue instalments without touching the machine clock.
 */
export async function createDisbursedLoan(
  fx: Fixture,
  params: {
    borrowerId: string
    guarantorId: string
    amount: number
    termMonths: number
    disbursedOn?: string
    approver: StaffActor
    disburser: StaffActor
  },
) {
  const { loan, reservation } = await applyForLoan({
    memberId: params.borrowerId,
    requestedAmount: params.amount,
    termMonths: params.termMonths,
    purpose: 'Stock for my shop',
    guarantorId: params.guarantorId,
  })
  await prisma.$transaction((tx) =>
    decideGuarantorRequest(tx, { reservationId: reservation.id, guarantorId: params.guarantorId, decision: 'ACCEPT' }),
  )
  await approveLoan({ loanId: loan.id, actor: params.approver, approvedAmount: params.amount })
  const disbursedOn = params.disbursedOn ?? lagosToday()
  if (disbursedOn < lagosToday()) {
    await prisma.loan.update({ where: { id: loan.id }, data: { approvedAt: new Date(`${disbursedOn}T08:00:00+01:00`) } })
  }
  await respondToLoanOffer({ loanId: loan.id, memberId: params.borrowerId, decision: 'ACCEPT' })
  await disburseLoan({
    loanId: loan.id,
    actor: params.disburser,
    amount: params.amount,
    valueDate: disbursedOn,
    bankReference: `${fx.prefix}-DSB-${loan.id.slice(0, 8)}`,
    evidenceFileId: await storedFile(fx, params.disburser.id),
  })
  return prisma.loan.findUniqueOrThrow({
    where: { id: loan.id },
    include: { instalments: { orderBy: { instalmentNumber: 'asc' } } },
  })
}

/**
 * An ACTIVE e-ajo group (₦10,000 a month, `totalSlots` slots) whose participants joined, had
 * their guarantor consent, were approved and activated on `startDate`.
 */
export async function createActiveEAjoGroup(
  fx: Fixture,
  params: {
    participants: Array<{ memberId: string; slot: number; guarantorId: string }>
    totalSlots?: 4 | 6 | 12
    startDate?: string
    contribution?: number
    capType?: PenaltyCapType
    capValue?: number
  },
) {
  const totalSlots = params.totalSlots ?? 4
  const owner = { id: OWNER_ID, role: UserRole.OWNER }
  const group = await prisma.eAjoGroup.create({
    data: {
      title: `${fx.prefix} group`,
      contributionAmount: params.contribution ?? 10000,
      frequency: EAjoFrequency.MONTHLY,
      duration: totalSlots === 4 ? EAjoDuration.FOUR_MONTHS : totalSlots === 6 ? EAjoDuration.SIX_MONTHS : EAjoDuration.TWELVE_MONTHS,
      durationMonths: totalSlots,
      totalSlots,
      status: EAjoStatus.PENDING,
      createdBy: OWNER_ID,
      latePenaltyDailyPercent: 1,
      penaltyCapType: params.capType ?? PenaltyCapType.FIXED_AMOUNT,
      penaltyCapValue: params.capValue ?? 1500,
    },
  })
  await prisma.eAjoSlotPolicy.createMany({
    data: Array.from({ length: totalSlots }, (_, i) => ({
      groupId: group.id,
      slotNumber: i + 1,
      earlySlotPenaltyPercent: i + 1 === totalSlots ? 0 : 10,
      createdById: OWNER_ID,
    })),
  })
  const participantIds: string[] = []
  for (const p of params.participants) {
    const joined = await prisma.$transaction((tx) =>
      joinEAjoGroup(tx, { memberId: p.memberId, groupId: group.id, slotNumber: p.slot, guarantorId: p.guarantorId, actor: { id: p.memberId, role: UserRole.USER } }),
    )
    await prisma.$transaction((tx) =>
      decideGuarantorRequest(tx, { reservationId: joined.reservation.id, guarantorId: p.guarantorId, decision: 'ACCEPT' }),
    )
    await prisma.$transaction((tx) => approveEAjoParticipant(tx, { eajoMemberId: joined.participant.id, actor: owner }))
    participantIds.push(joined.participant.id)
  }
  await prisma.$transaction((tx) =>
    activateEAjoGroup(tx, { groupId: group.id, actor: owner, startDate: params.startDate ?? lagosToday(), today: params.startDate ?? lagosToday() }),
  )
  return { groupId: group.id, participantIds }
}
