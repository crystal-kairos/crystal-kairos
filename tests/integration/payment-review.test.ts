/**
 * P3-07 — unified payment-review queue, review rules, value-date correction, SLA job and the
 * dual-control staff count (guide P3-07 "How to test").
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSession = vi.hoisted(() => ({ session: null as unknown }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => mockSession.session) }))
vi.mock('@/features/notification', () => ({ sendEmail: vi.fn(async () => undefined) }))

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  PaymentPeriodStatus,
  PaymentSubmissionStatus,
  SavingsFrequency,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { enforceDualControl } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { setSavingsProductTermRates } from '@/lib/services/rate-policy.service'
import { subscribeToSavingsPlan, submitSavingsDeposit } from '@/lib/services/savings.service'
import {
  confirmPaymentSubmission,
  createPaymentSubmission,
  rejectPaymentSubmission,
} from '@/lib/services/payments.service'
import { reversePayment } from '@/lib/services/reversal.service'
import {
  assertCanReviewSubmission,
  getPaymentReviewItem,
  listPaymentReviewQueue,
  listRecentlyConfirmed,
} from '@/lib/services/payment-review.service'
import { correctPaymentValueDate } from '@/lib/services/payment-value-date.service'
import { runReviewSlaJob } from '@/lib/jobs/review-sla.job'
import { AuditAction } from '@/lib/services/audit.service'

const prefix = `p307-${Date.now()}`
let ownerId: string
let owner: StaffActor
let savingsReviewer: StaffActor
let generalReviewer: StaffActor
let productId: string
let seq = 0

function staff(id: string, role: 'OWNER' | 'ADMIN', permissions: AdminPermission[]): StaffActor {
  return { id, email: `${id}@example.test`, name: id, role: role as StaffActor['role'], sessionVersion: 0, permissions }
}

async function createAdmin(tag: string, permissions: AdminPermission[]) {
  const u = await prisma.user.create({
    data: { email: `${prefix}-${tag}@example.test`, name: `Admin ${tag}`, role: UserRole.ADMIN, isActive: true, mfaEnabled: true },
  })
  for (const permission of permissions) {
    await prisma.adminPermissionGrant.create({ data: { adminUserId: u.id, permission, grantedById: ownerId } })
  }
  return staff(u.id, 'ADMIN', permissions)
}

async function createMember() {
  seq += 1
  const u = await prisma.user.create({
    data: { email: `${prefix}-m${seq}@example.test`, name: `P307 Member ${prefix} ${seq}`, role: UserRole.USER, isActive: true },
  })
  return u.id
}

async function receiptFile(uploadedById: string) {
  const f = await prisma.storedFile.create({
    data: {
      publicId: `${prefix}/r-${Math.random().toString(36).slice(2)}`,
      secureUrl: 'https://res.cloudinary.example/r',
      purpose: 'receipts',
      format: 'png',
      contentType: 'image/png',
      sizeBytes: 100,
      uploadedById,
    },
  })
  return f.id
}

async function newPlan(memberId: string, frequency: SavingsFrequency = SavingsFrequency.MONTHLY) {
  return subscribeToSavingsPlan({ memberId, productId, durationMonths: 6, targetAmount: 20000, frequency })
}

async function submit(memberId: string, savingsId: string, opts: { amount?: number; paidOn?: string; ref?: string; hash?: string; periodIds?: string[]; resubmissionOfId?: string } = {}) {
  const { submission } = await submitSavingsDeposit({
    memberId,
    savingsId,
    amount: opts.amount ?? 20000,
    paidOn: opts.paidOn ?? lagosToday(),
    bankReference: opts.ref,
    fileHash: opts.hash,
    periodIds: opts.periodIds,
    resubmissionOfId: opts.resubmissionOfId,
    receiptFileId: await receiptFile(memberId),
  })
  return submission
}

beforeAll(async () => {
  const o = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
  ownerId = o.id
  owner = staff(o.id, 'OWNER', [])
  savingsReviewer = await createAdmin('sav', [AdminPermission.SAVINGS_PAYMENTS_REVIEW])
  generalReviewer = await createAdmin('gen', [AdminPermission.TRANSACTIONS_REVIEW])
  const p = await prisma.savingsProduct.create({
    data: { type: SavingsType.REGULAR, title: `${prefix} Regular`, description: 'Test', icon: 'PiggyBank', createdBy: ownerId },
  })
  await setSavingsProductTermRates(ownerId, p.id, [{ durationMonths: 6, ratePercent: 12 }])
  productId = p.id
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('P3-07 payment review queue', { timeout: 60_000 }, () => {
  it('lists only receipts the reviewer may act on, oldest first, filtered and paginated', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const first = await submit(m, plan.id, { ref: `${prefix}-A` })
    // A wallet top-up receipt: only the general reviewer (TRANSACTIONS_REVIEW) or the owner may act on it.
    const { submission: wallet } = await createPaymentSubmission({
      memberId: m,
      claimedAmount: 5000,
      paidOn: lagosToday(),
      bankReference: `${prefix}-W`,
      targets: [{ targetType: 'WALLET', targetId: m, requestedAmount: 5000 }],
    })

    const search = `P307 Member ${prefix} ${seq}`
    const forSavings = await listPaymentReviewQueue(savingsReviewer, { search })
    expect(forSavings.items.map((i) => i.id)).toEqual([first.id])
    expect(forSavings.items[0].targets[0].productLabel).toContain('Savings')
    expect(forSavings.items[0].shieldNote).toMatch(/not charged late penalties/)
    await expect(assertCanReviewSubmission(savingsReviewer, wallet.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const forGeneral = await listPaymentReviewQueue(generalReviewer, { search })
    expect(forGeneral.items.map((i) => i.id)).toEqual([first.id, wallet.id])
    expect((await listPaymentReviewQueue(generalReviewer, { search, product: 'WALLET' })).items.map((i) => i.id)).toEqual([wallet.id])

    const page1 = await listPaymentReviewQueue(owner, { search, pageSize: 1, page: 1 })
    const page2 = await listPaymentReviewQueue(owner, { search, pageSize: 1, page: 2 })
    expect(page1.total).toBe(2)
    expect(page1.totalPages).toBe(2)
    expect([page1.items[0].id, page2.items[0].id]).toEqual([first.id, wallet.id])
  })

  it('flags receipts older than the SLA (48 h) and the SLA job records each breach once', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    const later = new Date(Date.now() + 49 * 3_600_000)
    const q = await listPaymentReviewQueue(owner, { search: s.submissionNumber }, { now: later })
    expect(q.items[0].slaBreached).toBe(true)
    expect((await listPaymentReviewQueue(owner, { search: s.submissionNumber, overdueOnly: true }, { now: later })).total).toBe(1)
    expect((await listPaymentReviewQueue(owner, { search: s.submissionNumber, overdueOnly: true })).total).toBe(0)

    const r1 = await runReviewSlaJob({ now: later })
    expect(r1.submissionIds).toContain(s.id)
    const r2 = await runReviewSlaJob({ now: later })
    expect(r2.submissionIds).not.toContain(s.id)
    expect(await prisma.auditEvent.count({ where: { action: AuditAction.PAYMENT_REVIEW_SLA_BREACHED, entityId: s.id } })).toBe(1)
  })

  it('confirms a receipt only once, with the reviewer and time recorded', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    const [a, b] = await Promise.allSettled([
      confirmPaymentSubmission({ submissionId: s.id, confirmedById: savingsReviewer.id }),
      rejectPaymentSubmission({ submissionId: s.id, reviewerId: generalReviewer.id, rejectionReason: 'Amount does not match' }),
    ])
    const outcomes = [a.status, b.status].sort()
    expect(outcomes).toEqual(['fulfilled', 'rejected'])
    const after = await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: s.id }, include: { payment: true } })
    expect([PaymentSubmissionStatus.CONFIRMED, PaymentSubmissionStatus.REJECTED]).toContain(after.status)
    expect(after.confirmedById).toBeTruthy()
    expect(after.confirmedAt).toBeTruthy()
    if (after.status === PaymentSubmissionStatus.CONFIRMED) {
      expect(await prisma.payment.count({ where: { submissionId: s.id } })).toBe(1)
    }
  })

  it('requires a meaningful rejection reason; the member re-uploads and the old rejection stays', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    await expect(
      rejectPaymentSubmission({ submissionId: s.id, reviewerId: savingsReviewer.id, rejectionReason: ' no ' }),
    ).rejects.toMatchObject({ code: 'REJECTION_REASON_REQUIRED' })
    await rejectPaymentSubmission({ submissionId: s.id, reviewerId: savingsReviewer.id, rejectionReason: 'Receipt is unreadable' })
    const again = await submit(m, plan.id, { resubmissionOfId: s.id })
    const item = await getPaymentReviewItem(savingsReviewer, again.id)
    expect(item.priorRejections).toEqual([
      expect.objectContaining({ submissionNumber: s.submissionNumber, reason: 'Receipt is unreadable' }),
    ])
    const old = await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: s.id } })
    expect(old.status).toBe(PaymentSubmissionStatus.REJECTED)
    expect(old.rejectionReason).toBe('Receipt is unreadable')
  })

  it('warns about duplicates and blocks confirming a duplicate of a confirmed payment (owner may override)', async () => {
    const m1 = await createMember()
    const m2 = await createMember()
    const p1 = await newPlan(m1)
    const p2 = await newPlan(m2)
    const ref = `${prefix}-dup ref`
    const paidOn = lagosToday()
    const a = await submit(m1, p1.id, { ref, paidOn })
    // Same reference written differently (case, spaces, punctuation) still matches.
    const b = await submit(m2, p2.id, { ref: ref.toUpperCase().replace(/-/g, ' / '), paidOn })

    const itemB = await getPaymentReviewItem(owner, b.id)
    expect(itemB.duplicates).toEqual([expect.objectContaining({ kind: 'REFERENCE', submissionId: a.id, status: 'SUBMITTED' })])

    await confirmPaymentSubmission({ submissionId: a.id, confirmedById: savingsReviewer.id })
    await expect(
      confirmPaymentSubmission({ submissionId: b.id, confirmedById: savingsReviewer.id, allowDuplicateOverride: true }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_PAYMENT' })
    // Only the owner can override.
    const res = await confirmPaymentSubmission({ submissionId: b.id, confirmedById: ownerId, allowDuplicateOverride: true, isOwner: true })
    expect(res.payment).toBeTruthy()
  })

  it('a reviewer can never review their own receipt', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    await expect(confirmPaymentSubmission({ submissionId: s.id, confirmedById: m })).rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN' })
    await expect(
      rejectPaymentSubmission({ submissionId: s.id, reviewerId: m, rejectionReason: 'Trying my own' }),
    ).rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN' })
  })
})

describe('P3-07 value-date correction after confirmation', { timeout: 60_000 }, () => {
  it('moves a late deposit into the grace window: forfeiture cleared, interest re-posted; audit kept', async () => {
    const today = lagosToday()
    const ymd = (x: Date | string) => (typeof x === 'string' ? x : formatDateOnly(x))
    const start = ymd(addDays(today, -62))
    const m = await createMember()
    const plan = await newPlan(m)
    // First deposit (value date = plan start, back-dated): starts the plan.
    const first = await submit(m, plan.id, { paidOn: today })
    const firstRes = await confirmPaymentSubmission({
      submissionId: first.id,
      confirmedById: savingsReviewer.id,
      valueDate: start,
      valueDateChangeReason: 'Bank statement date',
    })
    const periods = await prisma.savingsPeriod.findMany({ where: { savingsId: plan.id }, orderBy: { periodNumber: 'asc' } })
    const p2 = periods[1]
    const lateDate = ymd(addDays(formatDateOnly(p2.dueDate), 9)) // after the 7-day grace
    const graceDate = ymd(addDays(formatDateOnly(p2.dueDate), 5))

    const second = await submit(m, plan.id, { paidOn: today, periodIds: [p2.id] })
    const secondRes = await confirmPaymentSubmission({
      submissionId: second.id,
      confirmedById: savingsReviewer.id,
      valueDate: lateDate,
      valueDateChangeReason: 'Bank statement date',
    })
    expect((await prisma.savingsPeriod.findUniqueOrThrow({ where: { id: p2.id } })).interestForfeited).toBe(true)
    const lotBefore = await prisma.savingsLot.findFirstOrThrow({ where: { allocation: { paymentId: secondRes.payment.id } } })
    expect(lotBefore.interestBearing).toBe(false)

    const recent = await listRecentlyConfirmed(savingsReviewer, { search: second.submissionNumber })
    expect(recent.items[0].payment?.id).toBe(secondRes.payment.id)

    // Refusals: no reason, future date, the plan's first deposit.
    await expect(
      correctPaymentValueDate({ paymentId: secondRes.payment.id, newValueDate: graceDate, reason: '', actor: savingsReviewer }),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    await expect(
      correctPaymentValueDate({ paymentId: secondRes.payment.id, newValueDate: ymd(addDays(today, 1)), reason: 'Statement says so', actor: savingsReviewer }),
    ).rejects.toMatchObject({ code: 'FUTURE_DATE_NOT_ALLOWED' })
    await expect(
      correctPaymentValueDate({ paymentId: firstRes.payment.id, newValueDate: ymd(addDays(start, 1)), reason: 'Statement says so', actor: savingsReviewer }),
    ).rejects.toMatchObject({ code: 'FIRST_DEPOSIT_VALUE_DATE' })

    const res = await correctPaymentValueDate({
      paymentId: secondRes.payment.id,
      newValueDate: graceDate,
      reason: 'Bank statement shows the credit inside the grace period',
      actor: savingsReviewer,
    })
    expect(res.oldValueDate).toBe(lateDate)
    const period = await prisma.savingsPeriod.findUniqueOrThrow({ where: { id: p2.id } })
    expect(period.interestForfeited).toBe(false)
    expect(period.status).toBe(PaymentPeriodStatus.COMPLETED)
    const lot = await prisma.savingsLot.findUniqueOrThrow({ where: { id: lotBefore.id }, include: { accruals: true } })
    expect(formatDateOnly(lot.valueDate)).toBe(graceDate)
    expect(lot.interestBearing).toBe(true)
    expect(lot.accruals.filter((a) => !a.reversedAt).length).toBeGreaterThan(0)
    expect(formatDateOnly((await prisma.payment.findUniqueOrThrow({ where: { id: secondRes.payment.id } })).valueDate)).toBe(graceDate)
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: AuditAction.PAYMENT_VALUE_DATE_CORRECTED, entityId: secondRes.payment.id },
    })
    expect(audit.actorId).toBe(savingsReviewer.id)

    // A move of more than 30 days needs the owner; a reversed payment cannot be corrected.
    await expect(
      correctPaymentValueDate({ paymentId: secondRes.payment.id, newValueDate: ymd(addDays(graceDate, -40)), reason: 'Far back date', actor: savingsReviewer }),
    ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
    await reversePayment({ paymentId: secondRes.payment.id, reason: 'Test reversal', actor: { id: ownerId, role: 'OWNER' } })
    await expect(
      correctPaymentValueDate({ paymentId: secondRes.payment.id, newValueDate: lateDate, reason: 'After reversal', actor: owner }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' })
  })
})

describe('P3-07 dual control (A-19, owner decision for wave 3)', () => {
  function fakeDb(owners: string[], grantedAdmins: string[]) {
    const calls: unknown[] = []
    return {
      calls,
      db: {
        user: { findMany: async (args: unknown) => { calls.push(args); return owners.map((id) => ({ id })) } },
        adminPermissionGrant: {
          findMany: async (args: unknown) => { calls.push(args); return grantedAdmins.map((adminUserId) => ({ adminUserId })) },
        },
      } as unknown as typeof prisma,
    }
  }
  const perm = AdminPermission.LOANS_DISBURSE

  it('blocks the same person doing both halves when a second eligible staff member exists', async () => {
    const { db } = fakeDb(['owner-1'], ['admin-1'])
    await expect(
      enforceDualControl({ actor: staff('admin-1', 'ADMIN', [perm]), previousActorId: 'admin-1', requiredPermission: perm }, db),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })
    await expect(
      enforceDualControl({ actor: staff('owner-1', 'OWNER', []), previousActorId: 'owner-1', requiredPermission: perm }, db),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })
    expect(
      await enforceDualControl({ actor: staff('owner-1', 'OWNER', []), previousActorId: 'admin-1', requiredPermission: perm }, db),
    ).toEqual({ singleOperator: false })
  })

  it('lets only the owner do both when no second eligible staff exists, flagged SINGLE_OPERATOR', async () => {
    const { db, calls } = fakeDb(['owner-1'], [])
    expect(
      await enforceDualControl({ actor: staff('owner-1', 'OWNER', []), previousActorId: 'owner-1', requiredPermission: perm }, db),
    ).toEqual({ singleOperator: true })
    // Deactivated staff are not counted: both queries ask for active users only.
    expect(JSON.stringify(calls)).toContain('"isActive":true')
  })
})

describe('P3-07 server actions: review APIs are staff-only, ad-hoc creation disabled, member migration kept', { timeout: 60_000 }, () => {
  const signIn = (u: { id: string; email: string; name: string; role: string } | null) => {
    mockSession.session = u ? { user: { ...u, sessionVersion: 0 } } : null
  }

  it('a member cannot call the review actions', async () => {
    const { confirmReceiptAction, rejectReceiptAction, getPaymentReviewQueueAction, correctPaymentValueDateAction } =
      await import('@/models/admin/paymentReviewActions')
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    const member = await prisma.user.findUniqueOrThrow({ where: { id: m } })
    signIn({ id: member.id, email: member.email, name: member.name, role: 'USER' })
    expect((await getPaymentReviewQueueAction({})).success).toBe(false)
    expect((await confirmReceiptAction({ submissionId: s.id })).success).toBe(false)
    expect((await rejectReceiptAction({ submissionId: s.id, reason: 'Self rejection' })).success).toBe(false)
    expect(
      (await correctPaymentValueDateAction({ paymentId: s.id, newValueDate: lagosToday(), reason: 'Try it' })).success,
    ).toBe(false)
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: s.id } })).status).toBe(PaymentSubmissionStatus.SUBMITTED)
  })

  it('the queue actions confirm with the guard actor, never a client-supplied id', async () => {
    const { confirmReceiptAction } = await import('@/models/admin/paymentReviewActions')
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    const reviewer = await prisma.user.findUniqueOrThrow({ where: { id: savingsReviewer.id } })
    signIn({ id: reviewer.id, email: reviewer.email, name: reviewer.name, role: 'ADMIN' })
    const res = await confirmReceiptAction({ submissionId: s.id, confirmedById: ownerId } as never)
    expect(res.success).toBe(true)
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: s.id } })).confirmedById).toBe(reviewer.id)
  })

  it('direct loan creation and staff-recorded payments are refused; on-behalf enrolment is gated by owner switches and member creation works (OQ-23 / UF-05)', async () => {
    const loanActions = await import('@/models/admin/loanActions')
    const { createSavingsForMemberAction } = await import('@/models/admin/savingsActions')
    const { addMemberToEAjoGroupAction } = await import('@/models/admin/eajoActions')
    const transactionActions = await import('@/models/transactions/actions')
    const { createMemberAction } = await import('@/models/admin/actions')
    const { setSocietySetting } = await import('@/lib/services/society-settings.service')
    const { acquireSuiteLock } = await import('../support/suite-lock')
    const m = await createMember()
    const o = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } })
    signIn({ id: o.id, email: o.email, name: o.name, role: 'OWNER' })

    // P5-04: the refused ad-hoc actions (direct loan creation, staff-recorded legacy transactions) no longer exist.
    expect('createLoanForMemberAction' in loanActions).toBe(false)
    expect('createTransaction' in transactionActions).toBe(false)
    expect('transitionTransaction' in transactionActions).toBe(false)

    const lock = await acquireSuiteLock('society-settings-enrolment')
    try {
      // UF-05: both on-behalf switches are off by default -> STAFF_ENROLMENT_DISABLED
      await setSocietySetting('allowStaffEnrolSavings', false, ownerId)
      await setSocietySetting('allowStaffEnrolEAjo', false, ownerId)
      const savingsDisabled = await createSavingsForMemberAction({ userId: m, productId, durationMonths: 6, targetAmount: 1000, frequency: SavingsFrequency.MONTHLY })
      expect(savingsDisabled.success).toBe(false)
      expect((savingsDisabled as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')
      const eajoDisabled = await addMemberToEAjoGroupAction({ userId: m, groupId: '00000000-0000-4000-8000-000000000999', payoutPosition: 1, guarantorEmail: 'nobody@example.test' })
      expect(eajoDisabled.success).toBe(false)
      expect((eajoDisabled as { code?: string }).code).toBe('STAFF_ENROLMENT_DISABLED')

      // OQ-23: once enabled by the owner, staff may subscribe/apply on a member's behalf and the member's own
      // eligibility rules apply (this test member is not approved yet, exactly as if they had subscribed themselves).
      await setSocietySetting('allowStaffEnrolSavings', true, ownerId)
      await setSocietySetting('allowStaffEnrolEAjo', true, ownerId)
      const savings = await createSavingsForMemberAction({ userId: m, productId, durationMonths: 6, targetAmount: 1000, frequency: SavingsFrequency.MONTHLY })
      expect(savings.success).toBe(false)
      expect((savings as { code?: string }).code).toBe('INELIGIBLE_FOR_PRODUCT')
      const eajo = await addMemberToEAjoGroupAction({ userId: m, groupId: '00000000-0000-4000-8000-000000000999', payoutPosition: 1, guarantorEmail: 'nobody@example.test' })
      expect(eajo.success).toBe(false)
      expect((eajo as { code?: string }).code).not.toBe('AD_HOC_CREATION_DISABLED')
      expect((eajo as { code?: string }).code).not.toBe('STAFF_ENROLMENT_DISABLED')
    } finally {
      await prisma.societySetting.deleteMany({
        where: { key: { in: ['allowStaffEnrolSavings', 'allowStaffEnrolEAjo'] } },
      })
      await lock.release()
    }

    const migrated = await createMemberAction({ name: 'Migrated Member', email: `${prefix}-migrated@example.test` })
    expect(migrated.success).toBe(true)
  })
})

describe('P4-02 payment notifications (one row per recipient, committed with the change)', { timeout: 60_000 }, () => {
  async function notes(recipientId: string, type: string) {
    return prisma.notification.findMany({ where: { recipientId, type: type as never }, orderBy: { createdAt: 'asc' } })
  }

  it('tells eligible reviewers about a new receipt, the member about the review shield and the decision', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)

    // Reviewers who may review savings receipts get one in-app row each; members never get staff events.
    const savingsRows = await notes(savingsReviewer.id, 'RECEIPT_SUBMITTED')
    const generalRows = await notes(generalReviewer.id, 'RECEIPT_SUBMITTED')
    expect(savingsRows.filter((n) => n.dedupeKey === `receipt-submitted:${s.id}`)).toHaveLength(1)
    expect(generalRows.filter((n) => n.dedupeKey === `receipt-submitted:${s.id}`)).toHaveLength(1)
    expect(savingsRows[0].channel).toBe('IN_APP')
    expect(savingsRows[0].linkPath).toBe('/admin/verification')
    expect(await prisma.notification.count({ where: { recipientId: m, type: 'RECEIPT_SUBMITTED' } })).toBe(0)

    const shield = await notes(m, 'REVIEW_SHIELD_APPLIED')
    expect(shield).toHaveLength(1)
    expect(shield[0].linkPath).toBe(`/dashboard/${m}/savings/${plan.id}`)

    await rejectPaymentSubmission({ submissionId: s.id, reviewerId: savingsReviewer.id, rejectionReason: 'Receipt is unreadable' })
    const rejected = await notes(m, 'PAYMENT_REJECTED')
    expect(rejected.map((n) => n.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    const inApp = rejected.find((n) => n.channel === 'IN_APP')!
    expect(inApp.body).toContain('Receipt is unreadable')
    expect(inApp.readAt).toBeNull()
    const email = rejected.find((n) => n.channel === 'EMAIL')!
    // Outside a request the email waits in the outbox for the dispatch job.
    expect(email.status).toBe('PENDING')
    expect(email.attemptCount).toBe(0)

    const again = await submit(m, plan.id, { resubmissionOfId: s.id })
    await confirmPaymentSubmission({ submissionId: again.id, confirmedById: savingsReviewer.id })
    const confirmed = await notes(m, 'PAYMENT_CONFIRMED')
    expect(confirmed).toHaveLength(2)
    expect(confirmed.every((n) => n.dedupeKey === `payment-confirmed:${again.id}`)).toBe(true)

    // A replayed confirmation creates nothing new.
    await confirmPaymentSubmission({ submissionId: again.id, confirmedById: savingsReviewer.id })
    expect(await notes(m, 'PAYMENT_CONFIRMED')).toHaveLength(2)
  })

  it('a failed business transaction leaves no notification behind', async () => {
    const m = await createMember()
    const plan = await newPlan(m)
    const s = await submit(m, plan.id)
    const before = await prisma.notification.count({ where: { recipientId: m } })
    // Self-review is refused inside the transaction, after nothing was enqueued for the member.
    await expect(
      rejectPaymentSubmission({ submissionId: s.id, reviewerId: m, rejectionReason: 'Trying my own' }),
    ).rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN' })
    await expect(
      prisma.$transaction(async (tx) => {
        const { enqueueNotifications } = await import('@/features/notification/notification.service')
        await enqueueNotifications(tx, {
          event: 'PAYMENT_CONFIRMED' as never,
          recipientIds: [m],
          title: 'Should roll back',
          message: 'x',
        })
        throw new Error('rollback')
      }),
    ).rejects.toThrow('rollback')
    expect(await prisma.notification.count({ where: { recipientId: m } })).toBe(before)
  })
})
