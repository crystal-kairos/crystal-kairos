import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder = {
  session: null as { user: { id: string; role: string; email: string; sid?: string } } | null,
}
vi.mock('@/auth', () => ({ auth: vi.fn(async () => mockSessionHolder.session) }))
vi.mock('@/models/members/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/models/members/actions')>()
  return { ...actual, getSessionHelper: vi.fn(async () => mockSessionHolder.session) }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/services/reversal-notifications', () => ({
  deliverReversalNotices: vi.fn(async () => {}),
  emailReversalNotice: vi.fn(async () => {}),
}))

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationStatus,
  AllocationTargetType,
  CapacityBreachKind,
  DisbursementPurpose,
  DisbursementStatus,
  GuaranteeState,
  GuaranteeType,
  LedgerAccountType,
  LoanStatus,
  ManualCorrectionKind,
  PaymentPeriodStatus,
  PaymentStatus,
  PenaltyCapType,
  SavingsFrequency,
  SavingsStatus,
  SavingsType,
  StaffTaskStatus,
  SubmissionPurpose,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { postJournalEntry, postLoanDisbursement } from '@/lib/services/ledger.service'
import { confirmPaymentSubmission, createPaymentSubmission } from '@/lib/services/payments.service'
import { payLoanFromWallet } from '@/lib/services/loans.service'
import { getWalletBalance, getWalletSummary } from '@/lib/services/wallet.service'
import { reversalNeedsOwner, reversePayment } from '@/lib/services/reversal.service'
import { reverseDisbursement } from '@/lib/services/disbursement-reversal.service'
import { lockSequence } from '@/lib/db/sequence'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import {
  approveWalletWithdrawal,
  recordWalletWithdrawalPaid,
  requestWalletWithdrawal,
} from '@/lib/services/withdrawal.service'
import { reversePaymentAction } from '@/models/reversals/actions'

const D = (v: number | string | Prisma.Decimal) => new Prisma.Decimal(v)
const prefix = `p309_${Date.now()}`
const today = lagosToday()
const day = (offset: number) => formatDateOnly(addDays(today, offset))

describe('P3-09 — Payment and disbursement reversals (§2.10, D-13, A-13)', () => {
  let n = 0
  let reviewer: StaffActor // confirms receipts
  let admin: StaffActor // PAYMENTS_REVERSE
  let owner: { id: string; role: UserRole }
  let payer: StaffActor // pays wallet withdrawals (dual control vs reviewer)

  async function createUser(tag: string, role: UserRole = UserRole.USER) {
    n++
    return prisma.user.create({
      data: {
        email: `${prefix}_${tag}_${n}@kairos.test`,
        username: `${prefix}_${tag}_${n}`,
        name: `P309 ${tag}`,
        role,
        isActive: true,
        mfaEnabled: role !== UserRole.USER,
      },
    })
  }

  async function createStaff(tag: string, permissions: AdminPermission[]): Promise<StaffActor> {
    const u = await createUser(tag, UserRole.ADMIN)
    await prisma.adminPermissionGrant.createMany({
      data: permissions.map((permission) => ({ adminUserId: u.id, permission, grantedById: u.id })),
    })
    return { id: u.id, email: u.email, name: u.name, role: UserRole.ADMIN, sessionVersion: 0, permissions } as unknown as StaffActor
  }

  async function createLoan(borrowerId: string, instalments: Array<{ due: number; principal: number; interest: number }>) {
    const principal = instalments.reduce((s, i) => s + i.principal, 0)
    const loan = await prisma.loan.create({
      data: {
        userId: borrowerId,
        requestedAmount: principal,
        approvedAmount: principal,
        duration: instalments.length,
        interestRate: 5,
        purpose: 'P309 test',
        status: LoanStatus.ACTIVE,
        disbursedAt: parseDateOnly(day(-60)),
        latePenaltyDailyPercent: 0.5,
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: 10,
        approvedAt: new Date(Date.now() - 61 * 86400000),
      },
    })
    const rows = []
    for (let i = 0; i < instalments.length; i++) {
      rows.push(
        await prisma.loanInstalment.create({
          data: {
            loanId: loan.id,
            instalmentNumber: i + 1,
            dueDate: parseDateOnly(day(instalments[i].due)),
            principalDue: instalments[i].principal,
            interestDue: instalments[i].interest,
          },
        }),
      )
    }
    return { loan, instalments: rows }
  }

  async function submitAndConfirm(
    memberId: string,
    amount: number,
    paidOn: string,
    targets: Array<{ targetType: AllocationTargetType; targetId: string; targetPeriodId?: string; requestedAmount: number }>,
    purpose?: SubmissionPurpose,
  ) {
    const { submission } = await createPaymentSubmission({
      memberId,
      claimedAmount: amount,
      paidOn,
      purpose,
      bankReference: `${prefix}-REF-${++n}`,
      targets,
    })
    const res = await confirmPaymentSubmission({ submissionId: submission.id, confirmedById: reviewer.id })
    return res.payment
  }

  async function ledgerBalance(memberId: string, account: LedgerAccountType) {
    const agg = await prisma.journalLine.aggregate({
      where: { memberId, accountType: account },
      _sum: { debit: true, credit: true },
    })
    return D(agg._sum.debit ?? 0).minus(agg._sum.credit ?? 0)
  }

  async function createSavingsPlan(memberId: string, target: number, balance = 0, status: SavingsStatus = SavingsStatus.PENDING) {
    return prisma.savings.create({
      data: {
        userId: memberId,
        savingsType: SavingsType.FIXED,
        frequency: SavingsFrequency.ONCE,
        targetAmount: target,
        durationMonths: 12,
        ratePercentSnapshot: 12,
        rateVersionSnapshot: 1,
        currentBalance: balance,
        totalDeposited: balance,
        status,
        ...(status === SavingsStatus.ACTIVE
          ? { startDate: parseDateOnly(day(-90)), maturityDate: parseDateOnly(day(275)) }
          : {}),
      },
    })
  }

  beforeAll(async () => {
    reviewer = await createStaff('reviewer', [AdminPermission.TRANSACTIONS_REVIEW, AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    payer = await createStaff('payer', [AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    admin = await createStaff('reverser', [AdminPermission.PAYMENTS_REVERSE])
    const o = await createUser('owner', UserRole.OWNER)
    owner = { id: o.id, role: UserRole.OWNER }
  })

  afterAll(async () => {
    mockSessionHolder.session = null
    await prisma.$disconnect()
  })

  it('A-13: the owner is needed above ₦500,000 or after 30 days (pure rule)', () => {
    const now = new Date('2026-12-02T12:00:00Z')
    const recent = new Date('2026-11-20T12:00:00Z')
    expect(reversalNeedsOwner({ amount: 500000, confirmedAt: recent, threshold: 500000, now }).needsOwner).toBe(false)
    expect(reversalNeedsOwner({ amount: 500000.01, confirmedAt: recent, threshold: 500000, now })).toMatchObject({
      needsOwner: true,
      aboveThreshold: true,
    })
    expect(
      reversalNeedsOwner({ amount: 10, confirmedAt: new Date('2026-11-01T11:00:00Z'), threshold: 500000, now }),
    ).toMatchObject({ needsOwner: true, tooOld: true })
  })

  it('reverses a loan repayment: instalment reopens, penalties follow the value date, journal nets to zero, second reversal is a no-op', async () => {
    const m = await createUser('loan')
    const { loan, instalments } = await createLoan(m.id, [
      { due: -20, principal: 50000, interest: 15000 },
      { due: 40, principal: 50000, interest: 15000 },
    ])
    const inst1 = instalments[0]
    // Paid within the grace window (due +5): no penalty
    const payment = await submitAndConfirm(m.id, 65000, day(-15), [
      { targetType: AllocationTargetType.LOAN, targetId: loan.id, targetPeriodId: inst1.id, requestedAmount: 65000 },
    ])
    const paid = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(paid.status).toBe(PaymentPeriodStatus.COMPLETED)
    expect(Number(paid.penaltyAssessed)).toBe(0)

    // Missing reason is refused
    await expect(reversePayment({ paymentId: payment.id, reason: ' no ', actor: admin })).rejects.toMatchObject({
      code: 'REASON_REQUIRED',
    })

    const res = await reversePayment({ paymentId: payment.id, reason: 'Bank recalled the transfer', actor: admin, today })
    expect(res.isReplay).toBe(false)

    const after = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(Number(after.principalPaid)).toBe(0)
    expect(Number(after.interestPaid)).toBe(0)
    expect(after.status).toBe(PaymentPeriodStatus.OVERDUE)
    // Unpaid by value date from day +8 to today (+20): penalties accrued again
    expect(Number(after.penaltyAssessed)).toBeGreaterThan(0)
    expect((await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(LoanStatus.OVERDUE)

    const p = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { allocations: true } })
    expect(p.status).toBe(PaymentStatus.REVERSED)
    expect(p.reversedById).toBe(admin.id)
    expect(p.allocations.every((a) => a.status === AllocationStatus.REVERSED && a.reversedAt)).toBe(true)

    // The original entry is untouched; its reversal is linked and the pair nets to zero per account
    const originalId = p.allocations[0].journalEntryId!
    const reversal = await prisma.journalEntry.findFirstOrThrow({ where: { reversalOfId: originalId } })
    expect(reversal.idempotencyKey).toBe(`reversal:${payment.id}`)
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: { in: [originalId, reversal.id] } } })
    const net = new Map<string, Prisma.Decimal>()
    for (const l of lines) net.set(l.accountType, (net.get(l.accountType) ?? D(0)).plus(l.debit).minus(l.credit))
    for (const v of net.values()) expect(v.toFixed(2)).toBe('0.00')

    const entriesBefore = await prisma.journalEntry.count({ where: { idempotencyKey: { startsWith: `reversal:${payment.id}` } } })
    const again = await reversePayment({ paymentId: payment.id, reason: 'Second attempt', actor: admin })
    expect(again.isReplay).toBe(true)
    expect(await prisma.journalEntry.count({ where: { idempotencyKey: { startsWith: `reversal:${payment.id}` } } })).toBe(entriesBefore)
    const audits = await prisma.auditEvent.count({ where: { action: 'PAYMENT.REVERSED', entityId: payment.id } })
    expect(audits).toBe(1)
  })

  it('C9: a spent wallet credit reopens the wallet payment that used it and books the withdrawn rest as a shortfall receivable', async () => {
    const m = await createUser('c9')
    const { loan, instalments } = await createLoan(m.id, [{ due: 20, principal: 50000, interest: 15000 }, { due: 50, principal: 50000, interest: 15000 }])
    // ₦100,000 wallet top-up
    const topUp = await submitAndConfirm(m.id, 100000, day(-2), [], SubmissionPurpose.WALLET_TOPUP)
    expect((await getWalletBalance(m.id)).toFixed(2)).toBe('100000.00')
    // ₦65,000 applied to a loan instalment
    const walletPay = await payLoanFromWallet({ memberId: m.id, loanId: loan.id, amount: 65000, idempotencyKey: `${prefix}-c9` })
    expect((await prisma.loanInstalment.findUniqueOrThrow({ where: { id: instalments[0].id } })).status).toBe(
      PaymentPeriodStatus.COMPLETED,
    )
    // ₦30,000 withdrawn (paid out)
    await postJournalEntry(prisma, {
      sourceType: 'TEST_WALLET_WITHDRAWAL',
      sourceId: m.id,
      idempotencyKey: `${prefix}-c9-withdrawal`,
      description: 'Seed withdrawal',
      effectiveDate: parseDateOnly(today),
      lines: [
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, memberId: m.id, debit: 30000, credit: 0 },
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 0, credit: 30000 },
      ],
    })
    expect((await getWalletBalance(m.id)).toFixed(2)).toBe('5000.00')

    const res = await reversePayment({ paymentId: topUp.id, reason: 'Top-up transfer bounced', actor: admin, today })
    expect(res.reopenedPaymentIds).toEqual([walletPay.payment.id])
    expect(res.walletAbsorbed.toFixed(2)).toBe('70000.00')
    expect(res.shortfall.toFixed(2)).toBe('30000.00')

    // The loan application was reversed (instalment reopens) and the wallet is empty, never negative
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: walletPay.payment.id } })).status).toBe(PaymentStatus.REVERSED)
    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: instalments[0].id } })
    expect(Number(inst.principalPaid)).toBe(0)
    expect(inst.status).not.toBe(PaymentPeriodStatus.COMPLETED)
    expect((await getWalletBalance(m.id)).toFixed(2)).toBe('0.00')
    expect((await ledgerBalance(m.id, LedgerAccountType.REVERSAL_SHORTFALL_RECEIVABLE)).toFixed(2)).toBe('30000.00')
    const shortfallEntry = await prisma.journalEntry.findUniqueOrThrow({ where: { idempotencyKey: `reversal-shortfall:${topUp.id}` } })
    expect(shortfallEntry.sourceType).toBe('PAYMENT_REVERSAL')
  })

  it('savings: reversing a first deposit with later lots is refused with an owner task; the only deposit returns the plan to PENDING', async () => {
    const m = await createUser('savings')
    const plan = await createSavingsPlan(m.id, 100000)
    const first = await submitAndConfirm(m.id, 40000, day(-3), [
      { targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 40000 },
    ])
    const second = await submitAndConfirm(m.id, 30000, day(-1), [
      { targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 30000 },
    ])
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })).currentBalance.toFixed(2)).toBe('70000.00')

    await expect(reversePayment({ paymentId: first.id, reason: 'Wrong member credited', actor: admin })).rejects.toMatchObject({
      code: 'SAVINGS_FIRST_DEPOSIT_REVERSAL',
    })
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: first.id } })).status).toBe(PaymentStatus.CONFIRMED)
    const task = await prisma.manualCorrectionTask.findUniqueOrThrow({
      where: { idempotencyKey: `${ManualCorrectionKind.SAVINGS_FIRST_DEPOSIT_REVERSAL}:${first.id}` },
    })
    expect(task.status).toBe(StaffTaskStatus.OPEN)
    expect(task.savingsId).toBe(plan.id)
    // A repeat refusal does not create a second task
    await expect(reversePayment({ paymentId: first.id, reason: 'Wrong member credited', actor: admin })).rejects.toMatchObject({
      code: 'SAVINGS_FIRST_DEPOSIT_REVERSAL',
    })
    expect(await prisma.manualCorrectionTask.count({ where: { paymentId: first.id } })).toBe(1)

    // A later deposit is voided normally
    await reversePayment({ paymentId: second.id, reason: 'Duplicate receipt', actor: admin })
    const afterSecond = await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })
    expect(afterSecond.currentBalance.toFixed(2)).toBe('40000.00')
    expect(afterSecond.status).toBe(SavingsStatus.ACTIVE)
    const voided = await prisma.savingsLot.findFirstOrThrow({ where: { allocation: { paymentId: second.id } } })
    expect(voided.voidedAt).not.toBeNull()
    expect(voided.interestBearing).toBe(false)

    // Now the first deposit is the only lot: the plan goes back to PENDING
    const res = await reversePayment({ paymentId: first.id, reason: 'Wrong member credited', actor: admin })
    expect(res.savingsReturnedToPending).toEqual([plan.id])
    const pending = await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })
    expect(pending.status).toBe(SavingsStatus.PENDING)
    expect(pending.startDate).toBeNull()
    expect(pending.maturityDate).toBeNull()
    expect(pending.currentBalance.toFixed(2)).toBe('0.00')
    expect((await ledgerBalance(m.id, LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY)).toFixed(2)).toBe('0.00')

    // The plan can start again with a new first deposit
    await submitAndConfirm(m.id, 25000, day(0), [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 25000 }])
    const restarted = await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })
    expect(restarted.status).toBe(SavingsStatus.ACTIVE)
    expect(formatDateOnly(restarted.startDate!)).toBe(day(0))
  })

  it('reopens a completed loan, holds its guarantee again and raises a capacity alert without taking anything', async () => {
    const borrower = await createUser('borrower')
    const guarantor = await createUser('guarantor')
    const gSavings = await createSavingsPlan(guarantor.id, 20000, 20000, SavingsStatus.ACTIVE)
    const { loan, instalments } = await createLoan(borrower.id, [{ due: 10, principal: 50000, interest: 5000 }])
    const reservation = await prisma.guaranteeReservation.create({
      data: {
        guaranteeType: GuaranteeType.LOAN,
        guarantorId: guarantor.id,
        applicantId: borrower.id,
        loanId: loan.id,
        requestedAmount: 50000,
        consentedAmount: 50000,
        reservedAmount: 20000,
        state: GuaranteeState.CONSENTED,
        consentedAt: new Date(Date.now() - 62 * 86400000),
      },
    })
    const payment = await submitAndConfirm(borrower.id, 55000, day(-1), [
      { targetType: AllocationTargetType.LOAN, targetId: loan.id, targetPeriodId: instalments[0].id, requestedAmount: 55000 },
    ])
    expect((await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(LoanStatus.COMPLETED)
    expect((await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation.id } })).state).toBe(
      GuaranteeState.RELEASED,
    )

    const res = await reversePayment({ paymentId: payment.id, reason: 'Receipt was forged', actor: admin })
    const reopened = await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } })
    expect(reopened.status).toBe(LoanStatus.ACTIVE)
    expect(reopened.completedAt).toBeNull()
    const held = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation.id } })
    expect(held.state).toBe(GuaranteeState.CONSENTED)
    expect(held.reservedAmount.toFixed(2)).toBe('50000.00')

    // The guarantor's savings (20,000) no longer cover the 50,000 held: an alert, nothing seized
    expect(res.capacityAlertIds.length).toBe(1)
    const alert = await prisma.capacityBreachAlert.findUniqueOrThrow({ where: { id: res.capacityAlertIds[0] } })
    expect(alert.kind).toBe(CapacityBreachKind.GUARANTOR_UNDERFUNDED)
    expect(alert.memberId).toBe(guarantor.id)
    expect(alert.shortfall.toFixed(2)).toBe('30000.00')
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: gSavings.id } })).currentBalance.toFixed(2)).toBe('20000.00')
    expect(await prisma.payment.count({ where: { memberId: guarantor.id } })).toBe(0)
  })

  it('A-13: staff cannot reverse a payment confirmed more than 30 days ago; the owner can', async () => {
    const m = await createUser('old')
    const plan = await createSavingsPlan(m.id, 50000, 10000, SavingsStatus.ACTIVE)
    const earlier = await submitAndConfirm(m.id, 10000, day(-5), [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 10000 }])
    const old = await submitAndConfirm(m.id, 5000, day(-4), [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 5000 }])
    expect(earlier.id).toBeTruthy()
    await prisma.payment.update({ where: { id: old.id }, data: { confirmedAt: new Date(Date.now() - 31 * 86400000) } })

    await expect(reversePayment({ paymentId: old.id, reason: 'Late correction', actor: admin })).rejects.toMatchObject({
      code: 'OWNER_APPROVAL_REQUIRED',
    })
    const res = await reversePayment({ paymentId: old.id, reason: 'Late correction', actor: owner })
    expect(res.isReplay).toBe(false)
  })

  it('the reverse action needs PAYMENTS_REVERSE and a fresh step-up', async () => {
    const m = await createUser('action')
    const plan = await createSavingsPlan(m.id, 50000)
    await submitAndConfirm(m.id, 10000, day(-2), [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 10000 }])
    const second = await submitAndConfirm(m.id, 5000, day(-1), [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: 5000 }])

    const session = await prisma.userSession.create({
      data: {
        userId: admin.id,
        expiresAt: new Date(Date.now() + 3600000),
        idleExpiresAt: new Date(Date.now() + 1800000),
        mfaVerifiedAt: new Date(),
      },
    })
    mockSessionHolder.session = { user: { id: admin.id, role: UserRole.ADMIN, email: 'x@x.test', sid: session.id } }
    const refused = await reversePaymentAction({ paymentId: second.id, reason: 'Duplicate receipt' })
    expect(refused.success).toBe(false)
    expect(refused.success ? null : refused.code).toBe('STEP_UP_REQUIRED')

    await prisma.userSession.update({ where: { id: session.id }, data: { stepUpAt: new Date() } })
    const ok = await reversePaymentAction({ paymentId: second.id, reason: 'Duplicate receipt' })
    expect(ok.success).toBe(true)

    // Staff without PAYMENTS_REVERSE are refused
    mockSessionHolder.session = { user: { id: reviewer.id, role: UserRole.ADMIN, email: 'y@x.test' } }
    const forbidden = await reversePaymentAction({ paymentId: second.id, reason: 'Duplicate receipt' })
    expect(forbidden.success).toBe(false)
    mockSessionHolder.session = null
  })

  it('disbursement reversal of a paid wallet withdrawal uses the failed-payout path and the withdrawal can be paid again', async () => {
    const m = await createUser('wd')
    const bank = await prisma.bankAccount.create({
      data: {
        userId: m.id,
        bankName: 'GTBank',
        bankCode: '058',
        accountNumber: `0${String(Date.now()).slice(-6)}${String(++n).padStart(3, '0')}`,
        accountName: 'P309 wd',
        isPrimary: true,
        isVerified: true,
      },
    })
    await postJournalEntry(prisma, {
      sourceType: 'TEST_WALLET_TOPUP',
      sourceId: m.id,
      idempotencyKey: `${prefix}-wd-topup`,
      description: 'Seed wallet',
      effectiveDate: parseDateOnly(day(-10)),
      lines: [
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 40000, credit: 0 },
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, memberId: m.id, accountRefType: 'WALLET', accountRefId: m.id, debit: 0, credit: 40000 },
      ],
    })
    const w = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, { memberId: m.id, amount: 25000, bankAccountId: bank.id, idempotencyKey: `${prefix}-wd` }),
    )
    await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId: w.id, actor: reviewer }))
    const evidence = async () =>
      prisma.storedFile.create({
        data: {
          publicId: `${prefix}/evidence/${++n}`,
          secureUrl: `https://example.test/${prefix}/${n}.pdf`,
          purpose: 'receipts',
          resourceType: 'raw',
          format: 'pdf',
          contentType: 'application/pdf',
          sizeBytes: 1000,
          uploadedById: payer.id,
        },
      })
    const ev1 = await evidence()
    const paid = await prisma.$transaction((tx) =>
      recordWalletWithdrawalPaid(tx, { withdrawalId: w.id, valueDate: today, bankReference: `${prefix}-TRF1`, evidenceFileId: ev1.id, actor: payer }),
    )
    expect((await getWalletBalance(m.id)).toFixed(2)).toBe('15000.00')
    const disbursementId = paid.withdrawal.disbursementId!

    // Not reversible as a payment; a payout reversal needs a reason
    await expect(reverseDisbursement({ disbursementId, reason: '', actor: admin })).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const res = await reverseDisbursement({ disbursementId, reason: 'Bank returned the transfer', actor: admin })
    expect(res.isReplay).toBe(false)

    const back = await prisma.walletWithdrawal.findUniqueOrThrow({ where: { id: w.id } })
    expect(back.status).toBe(WalletWithdrawalStatus.APPROVED)
    expect(back.paidAt).toBeNull()
    expect((await prisma.disbursement.findUniqueOrThrow({ where: { id: disbursementId } })).status).toBe(DisbursementStatus.APPROVED)
    const wallet = await getWalletSummary(m.id)
    expect(wallet.totalBalance.toFixed(2)).toBe('40000.00')
    expect(wallet.heldBalance.toFixed(2)).toBe('25000.00')

    // Idempotent: a second request changes nothing
    expect((await reverseDisbursement({ disbursementId, reason: 'Bank returned the transfer', actor: admin })).isReplay).toBe(true)

    // Paid again under a new journal key
    const ev2 = await evidence()
    const repaid = await prisma.$transaction((tx) =>
      recordWalletWithdrawalPaid(tx, { withdrawalId: w.id, valueDate: today, bankReference: `${prefix}-TRF2`, evidenceFileId: ev2.id, actor: payer }),
    )
    expect(repaid.isReplay).toBe(false)
    const entry = await prisma.journalEntry.findUniqueOrThrow({ where: { id: repaid.journalEntryId! } })
    expect(entry.idempotencyKey).toBe(`wallet-withdrawal-paid:${w.id}:2`)
    expect((await getWalletBalance(m.id)).toFixed(2)).toBe('15000.00')
  })

  it('loan disbursement reversal returns the loan to accepted and removes its schedule; refused once repaid', async () => {
    const m = await createUser('ld')
    const bank = await prisma.bankAccount.create({
      data: { userId: m.id, bankName: 'GTBank', bankCode: '058', accountNumber: `1${String(Date.now()).slice(-6)}${String(++n).padStart(3, '0')}`, accountName: 'P309 ld', isPrimary: true, isVerified: true },
    })
    async function disbursedLoan(tag: string) {
      const { loan } = await createLoan(m.id, [{ due: 25, principal: 30000, interest: 1500 }])
      const d = await prisma.$transaction(async (tx) => {
        await lockSequence(tx, 'DSB')
        const last = await tx.disbursement.findFirst({ orderBy: { disbursementNumber: 'desc' }, select: { disbursementNumber: true } })
        return tx.disbursement.create({
        data: {
          disbursementNumber: formatSequentialNumber('DSB', nextSequenceAfter(last?.disbursementNumber ?? null)),
          recipientUserId: m.id,
          purpose: DisbursementPurpose.LOAN_DISBURSEMENT,
          amount: 30000,
          bankAccountId: bank.id,
          bankReference: `${prefix}-${tag}`,
          valueDate: parseDateOnly(day(-5)),
          status: DisbursementStatus.PAID,
          requestedById: reviewer.id,
          approvedById: reviewer.id,
          disbursedById: payer.id,
          disbursedAt: new Date(),
          idempotencyKey: `loan-disbursement:${loan.id}`,
        },
        })
      })
      const je = await prisma.$transaction((tx) =>
        postLoanDisbursement(tx, {
          amount: 30000,
          memberId: m.id,
          loanId: loan.id,
          effectiveDate: parseDateOnly(day(-5)),
          idempotencyKey: `loan-disbursement:${loan.id}`,
          postedById: payer.id,
        }),
      )
      await prisma.disbursement.update({ where: { id: d.id }, data: { journalEntryId: je.id } })
      await prisma.loan.update({ where: { id: loan.id }, data: { disbursementId: d.id, disbursementValueDate: parseDateOnly(day(-5)) } })
      return { loan, d, je }
    }

    const a = await disbursedLoan('a')
    await reverseDisbursement({ disbursementId: a.d.id, reason: 'Wrong account number', actor: admin })
    const loan = await prisma.loan.findUniqueOrThrow({ where: { id: a.loan.id } })
    expect(loan.status).toBe(LoanStatus.ACCEPTED)
    expect(loan.disbursementId).toBeNull()
    expect(await prisma.loanInstalment.count({ where: { loanId: a.loan.id } })).toBe(0)
    expect((await prisma.disbursement.findUniqueOrThrow({ where: { id: a.d.id } })).status).toBe(DisbursementStatus.FAILED)
    expect(await prisma.journalEntry.count({ where: { reversalOfId: a.je.id } })).toBe(1)
    expect((await ledgerBalance(m.id, LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL)).toFixed(2)).toBe('0.00')

    // A loan with a repayment cannot be "un-disbursed"
    const b = await disbursedLoan('b')
    const inst = await prisma.loanInstalment.findFirstOrThrow({ where: { loanId: b.loan.id } })
    await submitAndConfirm(m.id, 1000, day(-1), [
      { targetType: AllocationTargetType.LOAN, targetId: b.loan.id, targetPeriodId: inst.id, requestedAmount: 1000 },
    ])
    await expect(reverseDisbursement({ disbursementId: b.d.id, reason: 'Wrong account number', actor: admin })).rejects.toMatchObject({
      code: 'LOAN_HAS_ACTIVITY',
    })
  })
})
