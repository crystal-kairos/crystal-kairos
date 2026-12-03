import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder: { session: unknown } = { session: null }

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))
vi.mock('@/models/members/actions', () => ({
  getSessionHelper: vi.fn(async () => mockSessionHolder.session),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// Notices are best-effort emails; tests never reach the provider.
vi.mock('@/lib/services/recovery-notifications', () => ({
  deliverRecoveryNotices: vi.fn(async () => {}),
  emailRecoveryNotice: vi.fn(async () => {}),
}))

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationStatus,
  AllocationTargetType,
  GuaranteeState,
  GuaranteeType,
  LedgerAccountType,
  LoanStatus,
  PaymentComponentType,
  PaymentPeriodStatus,
  PaymentSource,
  PaymentStatus,
  PaymentSubmissionStatus,
  PenaltyCapType,
  RecoveryCaseStatus,
  RecoveryObligationType,
  SavingsFrequency,
  SavingsStatus,
  SavingsType,
  SavingsWithdrawalKind,
  UserRole,
} from '@/generated/prisma/client'
import { parseDateOnly } from '@/lib/domain/dates'
import { lockSequence } from '@/lib/db/sequence'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { postJournalEntry } from '@/lib/services/ledger.service'
import type { StaffActor } from '@/lib/authz/guards'
import {
  executeRecovery,
  holdCase,
  issueFinalNotice,
  previewExecution,
  releaseHold,
  waivePenalties,
  writeOffCase,
} from '@/lib/services/recovery.service'
import { runRecoveryCasesJob } from '@/lib/jobs/recovery-cases.job'
import { applyWallet, getWalletSummary } from '@/lib/services/wallet.service'
import { executeRecoveryAction } from '@/models/recovery/actions'
import { getGuaranteeUsageRecordsQuery } from '@/models/recovery/query'
import { getApplicantLoanExposure } from '@/lib/services/loan-capacity.service'
import { deliverRecoveryNotices } from '@/lib/services/recovery-notifications'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { reversePayment } from '@/lib/services/reversal.service'

const D = (s: string) => new Prisma.Decimal(s)

describe('P3-06B — Recovery cases, final notice and admin-approved execution (Integration)', () => {
  const prefix = `p306b_${Date.now()}`
  let n = 0
  let manager: StaffActor // RECOVERY_MANAGE + RECOVERY_EXECUTE + PENALTY_WAIVE
  let executor: StaffActor // RECOVERY_EXECUTE only
  let viewer: StaffActor // no recovery permissions
  let notifySpy: ReturnType<typeof vi.fn>

  async function createUser(tag: string, role: UserRole = UserRole.USER) {
    n++
    return prisma.user.create({
      data: {
        email: `${prefix}_${tag}_${n}@kairos.coop`,
        username: `${prefix}_${tag}_${n}`,
        name: `P306B ${tag}`,
        role,
        isActive: true,
        mfaEnabled: role !== UserRole.USER,
      },
    })
  }

  async function createStaff(tag: string, permissions: AdminPermission[]): Promise<StaffActor> {
    const u = await createUser(tag, UserRole.ADMIN)
    if (permissions.length) {
      await prisma.adminPermissionGrant.createMany({
        data: permissions.map((permission) => ({ adminUserId: u.id, permission, grantedById: u.id })),
      })
    }
    return { id: u.id, email: u.email, name: u.name, role: UserRole.ADMIN, sessionVersion: 0, permissions } as StaffActor
  }

  async function creditWallet(memberId: string, amount: number) {
    await postJournalEntry(prisma, {
      sourceType: 'TEST_WALLET_TOPUP',
      sourceId: memberId,
      idempotencyKey: `p306b-topup:${memberId}:${Math.random()}`,
      description: 'Seed wallet',
      effectiveDate: parseDateOnly('2026-01-05'),
      lines: [
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, memberId, debit: 0, credit: amount },
      ],
    })
  }

  /** A confirmed savings plan with one principal lot (payment + allocation + lot + journal). */
  async function createSavings(memberId: string, amount: number, status: SavingsStatus = SavingsStatus.ACTIVE) {
    const savings = await prisma.savings.create({
      data: {
        userId: memberId,
        savingsType: SavingsType.FIXED,
        frequency: SavingsFrequency.ONCE,
        targetAmount: amount,
        durationMonths: 12,
        ratePercentSnapshot: 12,
        rateVersionSnapshot: 1,
        currentBalance: amount,
        totalDeposited: amount,
        status,
        startDate: parseDateOnly('2026-01-01'),
        maturityDate: parseDateOnly(status === SavingsStatus.MATURED ? '2026-01-31' : '2027-01-01'),
      },
    })
    await prisma.$transaction(async (tx) => {
      await lockSequence(tx, 'PAY')
      const last = await tx.payment.findFirst({ orderBy: { paymentNumber: 'desc' }, select: { paymentNumber: true } })
      const payment = await tx.payment.create({
        data: {
          paymentNumber: formatSequentialNumber('PAY', nextSequenceAfter(last?.paymentNumber ?? null)),
          source: PaymentSource.RECEIPT,
          memberId,
          totalConfirmedAmount: amount,
          valueDate: parseDateOnly('2026-01-01'),
          status: PaymentStatus.CONFIRMED,
          confirmedById: manager.id,
          idempotencyKey: `p306b-savings:${savings.id}`,
        },
      })
      const entry = await postJournalEntry(tx, {
        sourceType: 'TEST_SAVINGS_DEPOSIT',
        sourceId: savings.id,
        idempotencyKey: `p306b-savings-je:${savings.id}`,
        description: 'Seed savings',
        effectiveDate: parseDateOnly('2026-01-01'),
        lines: [
          { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
          {
            accountType: LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY,
            memberId,
            accountRefType: 'SAVINGS',
            accountRefId: savings.id,
            debit: 0,
            credit: amount,
          },
        ],
      })
      const alloc = await tx.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          targetType: AllocationTargetType.SAVINGS,
          targetId: savings.id,
          componentType: PaymentComponentType.PRINCIPAL,
          amount,
          journalEntryId: entry.id,
        },
      })
      await tx.savingsLot.create({
        data: { savingsId: savings.id, allocationId: alloc.id, principal: amount, valueDate: parseDateOnly('2026-01-01') },
      })
    })
    return savings
  }

  /**
   * C1/C7 loan: ₦300,000, 0.5%/day penalty (₦1,500), cap 10%. Instalment 1 (50,000 + 15,000) due
   * 2026-02-10; instalment 2 due 2026-03-10 keeps the loan open.
   */
  async function createLoan(borrowerId: string, guarantorId: string | null, reserved = 50000) {
    const loan = await prisma.loan.create({
      data: {
        userId: borrowerId,
        requestedAmount: 300000,
        approvedAmount: 300000,
        duration: 6,
        interestRate: 5,
        purpose: 'P306B test',
        status: LoanStatus.ACTIVE,
        disbursedAt: parseDateOnly('2026-01-10'),
        latePenaltyDailyPercent: 0.5,
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: 10,
        approvedAt: new Date('2026-01-05T10:00:00Z'),
      },
    })
    const inst1 = await prisma.loanInstalment.create({
      data: { loanId: loan.id, instalmentNumber: 1, dueDate: parseDateOnly('2026-02-10'), principalDue: 50000, interestDue: 15000 },
    })
    await prisma.loanInstalment.create({
      data: { loanId: loan.id, instalmentNumber: 2, dueDate: parseDateOnly('2026-03-10'), principalDue: 50000, interestDue: 15000 },
    })
    let reservation = null
    if (guarantorId) {
      reservation = await prisma.guaranteeReservation.create({
        data: {
          guaranteeType: GuaranteeType.LOAN,
          guarantorId,
          applicantId: borrowerId,
          loanId: loan.id,
          requestedAmount: reserved,
          consentedAmount: reserved,
          reservedAmount: reserved,
          state: GuaranteeState.CONSENTED,
          consentedAt: new Date('2026-01-04T10:00:00Z'),
        },
      })
    }
    return { loan, inst1, reservation }
  }

  async function caseFor(instalmentId: string) {
    return prisma.recoveryCase.findUnique({
      where: {
        obligationType_obligationId: { obligationType: RecoveryObligationType.LOAN_INSTALMENT, obligationId: instalmentId },
      },
    })
  }

  /** Opens the case (25 Feb), issues the notice (25 Feb → deadline 4 Mar) and marks it ready (5 Mar). */
  async function readyCase(instalmentId: string) {
    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: notifySpy as never })
    const c = await caseFor(instalmentId)
    expect(c?.status).toBe(RecoveryCaseStatus.ELIGIBLE)
    await issueFinalNotice({ caseId: c!.id, staff: manager, today: '2026-02-25' })
    await runRecoveryCasesJob({ asOf: '2026-03-05', notify: notifySpy as never })
    const ready = await caseFor(instalmentId)
    expect(ready?.status).toBe(RecoveryCaseStatus.READY_FOR_EXECUTION)
    return ready!
  }

  async function journalLinesFor(entryIds: string[]) {
    return prisma.journalLine.findMany({ where: { journalEntryId: { in: entryIds } } })
  }

  function sumBy(lines: Array<{ accountType: LedgerAccountType; debit: Prisma.Decimal; credit: Prisma.Decimal }>, acc: LedgerAccountType, side: 'debit' | 'credit') {
    return lines.filter((l) => l.accountType === acc).reduce((s, l) => s.plus(l[side]), D('0'))
  }

  beforeAll(async () => {
    manager = await createStaff('manager', [
      AdminPermission.RECOVERY_MANAGE,
      AdminPermission.RECOVERY_EXECUTE,
      AdminPermission.PENALTY_WAIVE,
    ])
    executor = await createStaff('executor', [AdminPermission.RECOVERY_EXECUTE])
    viewer = await createStaff('viewer', [AdminPermission.LOANS_READ])
    notifySpy = vi.fn(async () => {})
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('opens exactly one case on day +15, reruns create nothing, moves no money and tells RECOVERY_MANAGE staff', async () => {
    const borrower = await createUser('open_borrower')
    await creditWallet(borrower.id, 10000)
    const { inst1 } = await createLoan(borrower.id, null)
    const journalBefore = await prisma.journalLine.count({ where: { memberId: borrower.id } })

    await runRecoveryCasesJob({ asOf: '2026-02-24', notify: notifySpy as never })
    expect(await caseFor(inst1.id)).toBeNull() // day +14

    vi.mocked(deliverRecoveryNotices).mockClear()
    const first = await runRecoveryCasesJob({ asOf: '2026-02-25', notify: notifySpy as never })
    const c = await caseFor(inst1.id)
    expect(c?.status).toBe(RecoveryCaseStatus.ELIGIBLE)
    expect(first.opened).toContain(c!.id)
    const recipients = first.notices.map((x) => x.recipientId)
    expect(recipients).toContain(manager.id)
    expect(recipients).not.toContain(executor.id)
    expect(recipients).not.toContain(viewer.id)
    expect(deliverRecoveryNotices).toHaveBeenCalled()

    const second = await runRecoveryCasesJob({ asOf: '2026-02-26', notify: notifySpy as never })
    expect(second.opened).not.toContain(c!.id)
    expect(await prisma.recoveryCase.count({ where: { obligationId: inst1.id } })).toBe(1)
    expect(await prisma.journalLine.count({ where: { memberId: borrower.id } })).toBe(journalBefore)
    expect((await getWalletSummary(borrower.id)).totalBalance.toFixed(2)).toBe('10000.00')
  })

  it('does not open or advance a case while a receipt is in review, nor while on hold, and closes it when paid', async () => {
    const borrower = await createUser('shield_borrower')
    const { loan, inst1 } = await createLoan(borrower.id, null)

    // A receipt in review blocks opening.
    const sub = await prisma.$transaction(async (tx) => {
      await lockSequence(tx, 'SUB')
      const last = await tx.paymentSubmission.findFirst({ orderBy: { submissionNumber: 'desc' }, select: { submissionNumber: true } })
      return tx.paymentSubmission.create({
        data: {
          submissionNumber: formatSequentialNumber('SUB', nextSequenceAfter(last?.submissionNumber ?? null)),
          memberId: borrower.id,
          claimedAmount: 65000,
          paidOn: parseDateOnly('2026-02-20'),
          status: PaymentSubmissionStatus.SUBMITTED,
          targets: {
            create: [{ targetType: AllocationTargetType.LOAN, targetId: loan.id, targetPeriodId: inst1.id, requestedAmount: 65000 }],
          },
        },
      })
    })
    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: false })
    expect(await caseFor(inst1.id)).toBeNull()

    // Receipt rejected → the case opens on the next run.
    await prisma.paymentSubmission.update({ where: { id: sub.id }, data: { status: PaymentSubmissionStatus.REJECTED } })
    await runRecoveryCasesJob({ asOf: '2026-02-26', notify: false })
    const c = (await caseFor(inst1.id))!
    expect(c.status).toBe(RecoveryCaseStatus.ELIGIBLE)

    const notice = await issueFinalNotice({ caseId: c.id, staff: manager, today: '2026-02-26' })
    expect(notice.noticeDeadline).toBe('2026-03-05') // notice date + finalNoticeDays (7)

    // A new receipt in review keeps the case at NOTICE_ISSUED after the deadline.
    await prisma.paymentSubmission.update({ where: { id: sub.id }, data: { status: PaymentSubmissionStatus.SUBMITTED } })
    await runRecoveryCasesJob({ asOf: '2026-03-06', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.NOTICE_ISSUED)
    await prisma.paymentSubmission.update({ where: { id: sub.id }, data: { status: PaymentSubmissionStatus.REJECTED } })

    // On hold: stays put until the hold ends.
    await holdCase({ caseId: c.id, staff: manager, reason: 'Member promised to pay', holdUntil: '2026-03-08', today: '2026-03-06' })
    await runRecoveryCasesJob({ asOf: '2026-03-07', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.ON_HOLD)
    await runRecoveryCasesJob({ asOf: '2026-03-08', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.ON_HOLD) // until-date is inclusive
    await runRecoveryCasesJob({ asOf: '2026-03-09', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.READY_FOR_EXECUTION)

    // Hold and release by staff returns to the previous state.
    await holdCase({ caseId: c.id, staff: manager, reason: 'Checking bank statement', today: '2026-03-09' })
    await releaseHold({ caseId: c.id, staff: manager })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.READY_FOR_EXECUTION)

    // Member pays the whole instalment from the wallet → closed as paid automatically.
    await creditWallet(borrower.id, 200000)
    await applyWallet({
      memberId: borrower.id,
      mode: 'MEMBER',
      targetType: 'LOAN',
      targetId: loan.id,
      periodId: inst1.id,
      asOf: '2026-03-09',
      actorId: borrower.id,
    })
    const closed = (await caseFor(inst1.id))!
    expect(closed.status).toBe(RecoveryCaseStatus.CLOSED_PAID)
    const actions = await prisma.recoveryAction.findMany({ where: { caseId: c.id }, orderBy: { createdAt: 'asc' } })
    expect(actions.map((a) => a.type)).toEqual([
      'OPENED',
      'NOTICE_ISSUED',
      'HELD',
      'HOLD_RELEASED',
      'MARKED_READY',
      'HELD',
      'HOLD_RELEASED',
      'CLOSED_PAID',
    ])
  })

  it('refuses execution before READY_FOR_EXECUTION, without RECOVERY_EXECUTE, without step-up, and by the notice issuer when another eligible user exists', async () => {
    const borrower = await createUser('refuse_borrower')
    await creditWallet(borrower.id, 5000)
    const { inst1 } = await createLoan(borrower.id, null)
    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: false })
    const c = (await caseFor(inst1.id))!

    await expect(
      executeRecovery({ caseId: c.id, staff: executor, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-02-25' }),
    ).rejects.toMatchObject({ code: 'NOT_READY_FOR_EXECUTION' })

    await issueFinalNotice({ caseId: c.id, staff: manager, today: '2026-02-25' })
    await expect(
      executeRecovery({ caseId: c.id, staff: executor, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-02-28' }),
    ).rejects.toMatchObject({ code: 'NOT_READY_FOR_EXECUTION' })

    await runRecoveryCasesJob({ asOf: '2026-03-05', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.READY_FOR_EXECUTION)

    await expect(
      executeRecovery({ caseId: c.id, staff: viewer, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-03-06' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // Same user who issued the notice, while other eligible users (executor, owner) exist.
    await expect(
      executeRecovery({ caseId: c.id, staff: manager, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-03-06' }),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })

    // The server action needs a fresh step-up (a mocked session without a sid is never stepped up).
    mockSessionHolder.session = { user: { id: executor.id, role: UserRole.ADMIN, email: executor.email } }
    const res = await executeRecoveryAction({
      caseId: c.id,
      attemptNumber: 1,
      confirmGuarantorStage: false,
      expected: { wallet: '5000.00', ownSavings: '0.00', guarantor: '0.00' },
    })
    expect(res.success).toBe(false)
    expect(res.success === false && res.code).toBe('STEP_UP_REQUIRED')
    mockSessionHolder.session = null

    // Nothing moved.
    expect((await getWalletSummary(borrower.id)).totalBalance.toFixed(2)).toBe('5000.00')
    expect((await caseFor(inst1.id))!.executionAttempts).toBe(0)

    // Write-off is OWNER-only.
    await expect(writeOffCase({ caseId: c.id, staff: manager, reason: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('reproduces Appendix C7 (scenario A): wallet 10,000 → savings 79,000 → guarantor 0, with the exact journal lines', async () => {
    const borrower = await createUser('c7a_borrower')
    const guarantor = await createUser('c7a_guarantor')
    await creditWallet(borrower.id, 10000)
    const savings = await createSavings(borrower.id, 100000)
    await createSavings(guarantor.id, 80000)
    const { inst1, reservation } = await createLoan(borrower.id, guarantor.id, 50000)
    const c = await readyCase(inst1.id)

    const preview = await previewExecution({ caseId: c.id, today: '2026-03-06' })
    expect(preview.obligation.due.penalty.toFixed(2)).toBe('24000.00') // 16 penalty days × 1,500
    expect(preview.obligation.outstanding.toFixed(2)).toBe('89000.00')
    expect(preview.withGuarantor.wallet.toFixed(2)).toBe('10000.00')
    expect(preview.withGuarantor.ownSavings.toFixed(2)).toBe('79000.00')
    expect(preview.withGuarantor.guarantor.toFixed(2)).toBe('0.00')
    // The preview wrote nothing.
    expect(await prisma.payment.count({ where: { memberId: borrower.id, source: PaymentSource.RECOVERY } })).toBe(0)

    const res = await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 1,
      confirmGuarantorStage: true,
      expected: { wallet: '10000.00', ownSavings: '79000.00', guarantor: '0.00' },
      today: '2026-03-06',
    })
    expect(res.total.toFixed(2)).toBe('89000.00')
    expect(res.residual.toFixed(2)).toBe('0.00')
    expect(res.status).toBe(RecoveryCaseStatus.CLOSED_PAID)

    const lines = await journalLinesFor(res.journalEntryIds)
    expect(sumBy(lines, LedgerAccountType.MEMBER_WALLET_LIABILITY, 'debit').toFixed(2)).toBe('10000.00')
    expect(sumBy(lines, LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY, 'debit').toFixed(2)).toBe('79000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_PENALTY_RECEIVABLE, 'credit').toFixed(2)).toBe('24000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_INTEREST_RECEIVABLE, 'credit').toFixed(2)).toBe('15000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL, 'credit').toFixed(2)).toBe('50000.00')
    const debits = lines.reduce((s, l) => s.plus(l.debit), D('0'))
    const credits = lines.reduce((s, l) => s.plus(l.credit), D('0'))
    expect(debits.toFixed(2)).toBe('89000.00')
    expect(credits.toFixed(2)).toBe('89000.00')

    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(inst.penaltyPaid.toFixed(2)).toBe('24000.00')
    expect(inst.interestPaid.toFixed(2)).toBe('15000.00')
    expect(inst.principalPaid.toFixed(2)).toBe('50000.00')
    expect(inst.status).toBe(PaymentPeriodStatus.COMPLETED)

    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: savings.id } })
    expect(plan.currentBalance.toFixed(2)).toBe('21000.00')
    expect(plan.status).toBe(SavingsStatus.ACTIVE)
    const lot = await prisma.savingsLot.findFirstOrThrow({ where: { savingsId: savings.id } })
    expect(lot.interestBearing).toBe(false) // forced withdrawal before maturity forfeits interest (§2.5)
    expect(lot.forfeitReason).toBe('RECOVERY')
    expect((await getWalletSummary(borrower.id)).totalBalance.toFixed(2)).toBe('0.00')
    const r = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation!.id } })
    expect(r.reservedAmount.toFixed(2)).toBe('50000.00')

    const loan = await prisma.loan.findUniqueOrThrow({ where: { id: inst.loanId } })
    expect(loan.status).toBe(LoanStatus.ACTIVE) // instalment 2 is not due yet
  })

  it('reproduces the C7 variant (scenario B): partial attempt, then a separate guarantor-stage approval; the reservation falls to 1,000', async () => {
    const borrower = await createUser('c7b_borrower')
    const guarantor = await createUser('c7b_guarantor')
    const otherApplicant = await createUser('c7b_other')
    await creditWallet(borrower.id, 10000)
    const ownSavings = await createSavings(borrower.id, 30000)
    const gSavings = await createSavings(guarantor.id, 80000)
    // The guarantor also secures someone else for 20,000: that part must never be touched.
    const otherLoan = await prisma.loan.create({
      data: {
        userId: otherApplicant.id,
        requestedAmount: 100000,
        approvedAmount: 100000,
        duration: 6,
        interestRate: 5,
        purpose: 'other',
        status: LoanStatus.ACTIVE,
      },
    })
    const otherReservation = await prisma.guaranteeReservation.create({
      data: {
        guaranteeType: GuaranteeType.LOAN,
        guarantorId: guarantor.id,
        applicantId: otherApplicant.id,
        loanId: otherLoan.id,
        requestedAmount: 20000,
        consentedAmount: 20000,
        reservedAmount: 20000,
        state: GuaranteeState.CONSENTED,
      },
    })
    const { inst1, reservation } = await createLoan(borrower.id, guarantor.id, 50000)
    const c = await readyCase(inst1.id)

    // Attempt 1 without the guarantor confirmation: wallet 10,000 + savings 30,000; 49,000 left.
    const first = await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 1,
      confirmGuarantorStage: false,
      expected: { wallet: '10000.00', ownSavings: '30000.00', guarantor: '0.00' },
      today: '2026-03-06',
    })
    expect(first.total.toFixed(2)).toBe('40000.00')
    expect(first.residual.toFixed(2)).toBe('49000.00')
    expect(first.status).toBe(RecoveryCaseStatus.EXECUTED)
    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(inst.penaltyPaid.toFixed(2)).toBe('24000.00')
    expect(inst.interestPaid.toFixed(2)).toBe('15000.00')
    expect(inst.principalPaid.toFixed(2)).toBe('1000.00')
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: ownSavings.id } })
    expect(plan.currentBalance.toFixed(2)).toBe('0.00')
    expect(plan.status).toBe(SavingsStatus.WITHDRAWN)
    expect(plan.withdrawalKind).toBe(SavingsWithdrawalKind.RECOVERY)
    expect((await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation!.id } })).reservedAmount.toFixed(2)).toBe('50000.00')

    // A rerun of the same approval is idempotent.
    const replay = await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 1,
      confirmGuarantorStage: false,
      today: '2026-03-06',
    })
    expect(replay.idempotentReplay).toBe(true)
    expect(replay.total.toFixed(2)).toBe('40000.00')
    expect(await prisma.payment.count({ where: { memberId: borrower.id, source: PaymentSource.RECOVERY } })).toBe(2)

    // Attempt 2: a new approval with the separate guarantor confirmation.
    const preview = await previewExecution({ caseId: c.id, today: '2026-03-06' })
    expect(preview.nextAttemptNumber).toBe(2)
    expect(preview.withoutGuarantor.total.toFixed(2)).toBe('0.00')
    expect(preview.withGuarantor.guarantor.toFixed(2)).toBe('49000.00')
    const second = await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 2,
      confirmGuarantorStage: true,
      expected: { wallet: '0.00', ownSavings: '0.00', guarantor: '49000.00' },
      today: '2026-03-06',
    })
    expect(second.guarantor.toFixed(2)).toBe('49000.00')
    expect(second.status).toBe(RecoveryCaseStatus.CLOSED_PAID)

    const r = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation!.id } })
    expect(r.reservedAmount.toFixed(2)).toBe('1000.00')
    const other = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: otherReservation.id } })
    expect(other.reservedAmount.toFixed(2)).toBe('20000.00')
    const g = await prisma.savings.findUniqueOrThrow({ where: { id: gSavings.id } })
    expect(g.currentBalance.toFixed(2)).toBe('31000.00') // ≥ the 20,000 still reserved for the other loan

    const lines = await journalLinesFor(second.journalEntryIds)
    const gLine = lines.find((l) => l.accountType === LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY)
    expect(gLine?.memberId).toBe(guarantor.id)
    expect(gLine?.debit.toFixed(2)).toBe('49000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL, 'credit').toFixed(2)).toBe('49000.00')

    const fundings = await prisma.recoveryFunding.findMany({ where: { caseId: c.id } })
    expect(fundings.map((f) => f.source).sort()).toEqual(['GUARANTOR_SAVINGS', 'OWN_SAVINGS', 'WALLET'])

    // OQ-22: the guarantor and the borrower can both see when the guarantor's savings were used.
    mockSessionHolder.session = { user: { id: guarantor.id, role: UserRole.USER, email: guarantor.email } }
    const gView = await getGuaranteeUsageRecordsQuery(guarantor.id)
    mockSessionHolder.session = { user: { id: borrower.id, role: UserRole.USER, email: borrower.email } }
    const bView = await getGuaranteeUsageRecordsQuery(borrower.id)
    const otherView = await getGuaranteeUsageRecordsQuery(guarantor.id) // borrower asking for someone else
    mockSessionHolder.session = null
    expect(gView.success && gView.data).toEqual([
      expect.objectContaining({ role: 'GUARANTOR', amount: '49000.00', usedOn: '2026-03-06', label: 'Loan instalment 1', reversed: false }),
    ])
    expect(bView.success && bView.data).toEqual([expect.objectContaining({ role: 'BORROWER', amount: '49000.00' })])
    expect(otherView.success).toBe(false)
  })

  it('P3-09: reversing recovery payments gives the savings, the plan and the guarantee back and reopens the debt', async () => {
    const borrower = await createUser('rev_borrower')
    const guarantor = await createUser('rev_guarantor')
    await creditWallet(borrower.id, 10000)
    const ownSavings = await createSavings(borrower.id, 30000)
    const gSavings = await createSavings(guarantor.id, 80000)
    const { inst1, reservation } = await createLoan(borrower.id, guarantor.id, 50000)
    const c = await readyCase(inst1.id)
    await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 1,
      confirmGuarantorStage: false,
      expected: { wallet: '10000.00', ownSavings: '30000.00', guarantor: '0.00' },
      today: '2026-03-06',
    })
    const second = await executeRecovery({
      caseId: c.id,
      staff: executor,
      attemptNumber: 2,
      confirmGuarantorStage: true,
      expected: { wallet: '0.00', ownSavings: '0.00', guarantor: '49000.00' },
      today: '2026-03-06',
    })
    expect(second.status).toBe(RecoveryCaseStatus.CLOSED_PAID)

    const fundings = await prisma.recoveryFunding.findMany({ where: { caseId: c.id } })
    const gPaymentId = fundings.find((f) => f.source === 'GUARANTOR_SAVINGS')!.paymentId!
    const ownPaymentId = fundings.find((f) => f.source === 'OWN_SAVINGS')!.paymentId!
    const reverser = { id: manager.id, role: UserRole.ADMIN }

    await reversePayment({ paymentId: gPaymentId, reason: 'Guarantor stage approved in error', actor: reverser })
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: gSavings.id } })).currentBalance.toFixed(2)).toBe('80000.00')
    expect((await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation!.id } })).reservedAmount.toFixed(2)).toBe('50000.00')
    const gFunding = await prisma.recoveryFunding.findFirstOrThrow({ where: { paymentId: gPaymentId } })
    expect(gFunding.reversedAt).not.toBeNull()
    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(inst.principalPaid.toFixed(2)).toBe('1000.00')
    expect((await prisma.recoveryCase.findUniqueOrThrow({ where: { id: c.id } })).totalRecovered.toFixed(2)).toBe('40000.00')

    await reversePayment({ paymentId: ownPaymentId, reason: 'Own savings taken in error', actor: reverser })
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: ownSavings.id } })
    expect(plan.currentBalance.toFixed(2)).toBe('30000.00')
    expect(plan.status).toBe(SavingsStatus.ACTIVE)
    expect(plan.withdrawalKind).toBeNull()
  })

  it('never takes more than the guarantor can give without touching their other reservations', async () => {
    const borrower = await createUser('cap_borrower')
    const guarantor = await createUser('cap_guarantor')
    const otherApplicant = await createUser('cap_other')
    await createSavings(guarantor.id, 60000)
    const otherLoan = await prisma.loan.create({
      data: { userId: otherApplicant.id, requestedAmount: 100000, approvedAmount: 100000, duration: 6, interestRate: 5, purpose: 'other', status: LoanStatus.ACTIVE },
    })
    await prisma.guaranteeReservation.create({
      data: {
        guaranteeType: GuaranteeType.LOAN,
        guarantorId: guarantor.id,
        applicantId: otherApplicant.id,
        loanId: otherLoan.id,
        requestedAmount: 20000,
        consentedAmount: 20000,
        reservedAmount: 20000,
        state: GuaranteeState.CONSENTED,
      },
    })
    const { inst1 } = await createLoan(borrower.id, guarantor.id, 50000)
    const c = await readyCase(inst1.id)
    const preview = await previewExecution({ caseId: c.id, today: '2026-03-06' })
    // 60,000 savings − 20,000 reserved for the other loan = 40,000 < this reservation (50,000).
    expect(preview.availability.guarantorAvailable.toFixed(2)).toBe('40000.00')
    expect(preview.withGuarantor.guarantor.toFixed(2)).toBe('40000.00')
    expect(preview.withGuarantor.residualTotal.toFixed(2)).toBe('49000.00')
  })

  it('serialises concurrent approvals of the same attempt: money moves once', async () => {
    const borrower = await createUser('race_borrower')
    await creditWallet(borrower.id, 30000)
    const { inst1 } = await createLoan(borrower.id, null)
    const c = await readyCase(inst1.id)
    const attempt = () =>
      executeRecovery({ caseId: c.id, staff: executor, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-03-06' })
    const results = await Promise.allSettled([attempt(), attempt(), attempt()])
    const fulfilled = results.filter((r) => r.status === 'fulfilled') as Array<PromiseFulfilledResult<Awaited<ReturnType<typeof attempt>>>>
    expect(fulfilled.length).toBeGreaterThan(0)
    expect(fulfilled.filter((r) => !r.value.idempotentReplay)).toHaveLength(1)
    expect(await prisma.payment.count({ where: { memberId: borrower.id, source: PaymentSource.RECOVERY } })).toBe(1)
    expect((await getWalletSummary(borrower.id)).totalBalance.toFixed(2)).toBe('0.00')
    const after = (await caseFor(inst1.id))!
    expect(after.executionAttempts).toBe(1)
    expect(after.totalRecovered.toFixed(2)).toBe('30000.00')
  })

  it('refuses an execution whose amounts changed since the preview', async () => {
    const borrower = await createUser('stale_borrower')
    await creditWallet(borrower.id, 20000)
    const { inst1 } = await createLoan(borrower.id, null)
    const c = await readyCase(inst1.id)
    await expect(
      executeRecovery({
        caseId: c.id,
        staff: executor,
        attemptNumber: 1,
        confirmGuarantorStage: false,
        expected: { wallet: '10000.00', ownSavings: '0.00', guarantor: '0.00' },
        today: '2026-03-06',
      }),
    ).rejects.toMatchObject({ code: 'STALE_PREVIEW' })
  })

  it('waives penalties with a journal entry and closes the case as waived when nothing else is due', async () => {
    const borrower = await createUser('waive_borrower')
    await creditWallet(borrower.id, 65000)
    const { inst1 } = await createLoan(borrower.id, null)
    const c = await readyCase(inst1.id)

    // A partial recovery on 6 Mar leaves principal due at the end of that day, so 6 Mar accrues.
    await executeRecovery({ caseId: c.id, staff: executor, attemptNumber: 1, confirmGuarantorStage: false, today: '2026-03-06' })
    const afterPartial = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(afterPartial.penaltyAssessed.toFixed(2)).toBe('25500.00')
    expect(afterPartial.penaltyPaid.toFixed(2)).toBe('24000.00')
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.EXECUTED)

    // A loan whose only remaining debt is penalties: waive part, then the rest.
    const b2 = await createUser('waive_borrower2')
    const { loan: l2, inst1: i2 } = await createLoan(b2.id, null)
    const c2 = await readyCase(i2.id)
    await recalculateLateness({ obligationType: 'LOAN', obligationId: l2.id, asOf: '2026-03-05' }) // penalty job
    await prisma.$transaction(async (tx) => {
      await lockSequence(tx, 'PAY')
      const last = await tx.payment.findFirst({ orderBy: { paymentNumber: 'desc' }, select: { paymentNumber: true } })
      const payment = await tx.payment.create({
        data: {
          paymentNumber: formatSequentialNumber('PAY', nextSequenceAfter(last?.paymentNumber ?? null)),
          source: PaymentSource.RECEIPT,
          memberId: b2.id,
          totalConfirmedAmount: 65000,
          valueDate: parseDateOnly('2026-03-06'),
          confirmedById: manager.id,
          idempotencyKey: `p306b-pi:${i2.id}`,
        },
      })
      for (const [componentType, amount] of [
        [PaymentComponentType.INTEREST, 15000],
        [PaymentComponentType.PRINCIPAL, 50000],
      ] as const) {
        await tx.paymentAllocation.create({
          data: { paymentId: payment.id, targetType: AllocationTargetType.LOAN, targetId: l2.id, periodId: i2.id, componentType, amount },
        })
      }
    })
    await recalculateLateness({ obligationType: 'LOAN', obligationId: l2.id, asOf: '2026-03-06' })
    await expect(waivePenalties({ caseId: c2.id, staff: viewer, reason: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      waivePenalties({ caseId: c2.id, staff: manager, reason: 'Goodwill', amount: '30000', today: '2026-03-06' }),
    ).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    const part = await waivePenalties({ caseId: c2.id, staff: manager, reason: 'Goodwill', amount: '4000', today: '2026-03-06' })
    expect(part.closed).toBe(false)
    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: i2.id } })
    expect(inst.penaltyWaived.toFixed(2)).toBe('4000.00')
    const waiverLines = await prisma.journalLine.findMany({
      where: { journalEntry: { sourceType: 'PENALTY_WAIVER', idempotencyKey: `recovery-waiver:${c2.id}:1` } },
    })
    expect(sumBy(waiverLines, LedgerAccountType.WAIVER_EXPENSE, 'debit').toFixed(2)).toBe('4000.00')
    expect(sumBy(waiverLines, LedgerAccountType.LOAN_PENALTY_RECEIVABLE, 'credit').toFixed(2)).toBe('4000.00')

    const rest = await waivePenalties({ caseId: c2.id, staff: manager, reason: 'Goodwill', today: '2026-03-06' })
    expect(rest.closed).toBe(true)
    expect((await caseFor(i2.id))!.status).toBe(RecoveryCaseStatus.CLOSED_WAIVED)
  })

  it('opens e-ajo cases and allows the guarantor stage only after the payout', async () => {
    const owner = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
    const borrower = await createUser('eajo_borrower')
    const guarantor = await createUser('eajo_guarantor')
    await createSavings(guarantor.id, 50000)
    const group = await prisma.eAjoGroup.create({
      data: {
        title: `${prefix} group`,
        contributionAmount: 10000,
        frequency: 'MONTHLY',
        duration: 'TWELVE_MONTHS',
        totalSlots: 12,
        status: 'ACTIVE',
        startDate: parseDateOnly('2026-01-10'),
        createdBy: owner.id,
        latePenaltyDailyPercent: 0,
      },
    })
    const member = await prisma.eAjoMember.create({
      data: { groupId: group.id, userId: borrower.id, payoutPosition: 2, status: 'ACTIVE' },
    })
    await prisma.eAjoPayout.create({
      data: {
        eajoMemberId: member.id,
        expectedPayout: 120000,
        advanceAmount: 100000,
        earlySlotPenaltyPercent: 10,
        earlySlotPenalty: 10000,
        netPayout: 110000,
        status: 'NOT_ELIGIBLE',
      },
    })
    await prisma.guaranteeReservation.create({
      data: {
        guaranteeType: GuaranteeType.EAJO,
        guarantorId: guarantor.id,
        applicantId: borrower.id,
        eajoMemberId: member.id,
        requestedAmount: 100000,
        consentedAmount: 100000,
        reservedAmount: 100000,
        state: GuaranteeState.CONSENTED,
      },
    })
    const period = await prisma.eAjoContributionPeriod.create({
      data: { eajoMemberId: member.id, periodNumber: 1, dueDate: parseDateOnly('2026-02-10'), contributionDue: 10000 },
    })

    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: false })
    const c = await prisma.recoveryCase.findUniqueOrThrow({
      where: { obligationType_obligationId: { obligationType: RecoveryObligationType.EAJO_PERIOD, obligationId: period.id } },
    })
    expect(c.status).toBe(RecoveryCaseStatus.ELIGIBLE)
    expect(c.eajoMemberId).toBe(member.id)
    expect(c.guarantorId).toBe(guarantor.id)

    const before = await previewExecution({ caseId: c.id, today: '2026-02-26' })
    expect(before.availability.guarantorAvailable.toFixed(2)).toBe('0.00')
    expect(before.availability.guarantorNote).toMatch(/after this participant has received the payout/)

    await prisma.eAjoPayout.update({ where: { eajoMemberId: member.id }, data: { status: 'PAID' } })
    const after = await previewExecution({ caseId: c.id, today: '2026-02-26' })
    expect(after.withGuarantor.guarantor.toFixed(2)).toBe('10000.00')
  })

  it('lets only the OWNER write off a case: written-off amounts stop being owed, penalties stop, bad debt is booked', async () => {
    const ownerRow = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
    const owner = { id: ownerRow.id, email: ownerRow.email, name: ownerRow.name, role: UserRole.OWNER, sessionVersion: 0, permissions: Object.values(AdminPermission) } as StaffActor
    const borrower = await createUser('wo_borrower')
    const guarantor = await createUser('wo_guarantor')
    await createSavings(guarantor.id, 80000)
    const { loan, inst1, reservation } = await createLoan(borrower.id, guarantor.id, 50000)
    const c = await readyCase(inst1.id)
    const exposureBefore = await getApplicantLoanExposure(borrower.id)

    await expect(writeOffCase({ caseId: c.id, staff: manager, reason: 'Uncollectable' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(writeOffCase({ caseId: c.id, staff: owner, reason: ' ' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' })

    const res = await writeOffCase({ caseId: c.id, staff: owner, reason: 'Member emigrated, uncollectable', today: '2026-03-06' })
    expect(res.writtenOff.toFixed(2)).toBe('89000.00')

    const inst = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(inst.principalWrittenOff.toFixed(2)).toBe('50000.00')
    expect(inst.interestWrittenOff.toFixed(2)).toBe('15000.00')
    expect(inst.penaltyWaived.toFixed(2)).toBe('24000.00')
    expect(inst.principalPaid.toFixed(2)).toBe('0.00') // never counted as paid
    expect(inst.status).toBe(PaymentPeriodStatus.COMPLETED)
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.CLOSED_WRITTEN_OFF)
    const loanAfter = await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } })
    expect(loanAfter.isDefaulted).toBe(true)
    expect(loanAfter.status).toBe(LoanStatus.ACTIVE) // instalment 2 is still owed

    const lines = await journalLinesFor([res.journalEntryId])
    expect(sumBy(lines, LedgerAccountType.BAD_DEBT_EXPENSE, 'debit').toFixed(2)).toBe('89000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_PENALTY_RECEIVABLE, 'credit').toFixed(2)).toBe('24000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_INTEREST_RECEIVABLE, 'credit').toFixed(2)).toBe('15000.00')
    expect(sumBy(lines, LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL, 'credit').toFixed(2)).toBe('50000.00')

    // No penalty accrues on instalment 1 after the write-off; exposure fell by the principal written off.
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id, asOf: '2026-03-09' })
    const later = await prisma.loanInstalment.findUniqueOrThrow({ where: { id: inst1.id } })
    expect(later.penaltyAssessed.toFixed(2)).toBe('24000.00')
    expect(later.status).toBe(PaymentPeriodStatus.COMPLETED)
    expect(exposureBefore.minus(await getApplicantLoanExposure(borrower.id)).toFixed(2)).toBe('50000.00')
    // The guarantor's reservation is not increased (released only as exposure falls).
    const r = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: reservation!.id } })
    expect(r.reservedAmount.lte(50000)).toBe(true)
    // The job does not reopen a written-off case.
    await runRecoveryCasesJob({ asOf: '2026-03-10', notify: false })
    expect((await caseFor(inst1.id))!.status).toBe(RecoveryCaseStatus.CLOSED_WRITTEN_OFF)
  })

  it('refuses writing off e-ajo arrears before the payout', async () => {
    const ownerRow = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
    const owner = { id: ownerRow.id, email: ownerRow.email, name: ownerRow.name, role: UserRole.OWNER, sessionVersion: 0, permissions: Object.values(AdminPermission) } as StaffActor
    const borrower = await createUser('wo_eajo')
    const group = await prisma.eAjoGroup.create({
      data: {
        title: `${prefix} wo group`, contributionAmount: 10000, frequency: 'MONTHLY', duration: 'TWELVE_MONTHS',
        totalSlots: 12, status: 'ACTIVE', startDate: parseDateOnly('2026-01-10'), createdBy: ownerRow.id, latePenaltyDailyPercent: 0,
      },
    })
    const member = await prisma.eAjoMember.create({ data: { groupId: group.id, userId: borrower.id, payoutPosition: 5, status: 'ACTIVE' } })
    await prisma.eAjoPayout.create({
      data: { eajoMemberId: member.id, expectedPayout: 120000, advanceAmount: 70000, earlySlotPenaltyPercent: 0, earlySlotPenalty: 0, netPayout: 120000, status: 'NOT_ELIGIBLE' },
    })
    const period = await prisma.eAjoContributionPeriod.create({
      data: { eajoMemberId: member.id, periodNumber: 1, dueDate: parseDateOnly('2026-02-10'), contributionDue: 10000 },
    })
    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: false })
    const c = await prisma.recoveryCase.findUniqueOrThrow({
      where: { obligationType_obligationId: { obligationType: RecoveryObligationType.EAJO_PERIOD, obligationId: period.id } },
    })
    await expect(writeOffCase({ caseId: c.id, staff: owner, reason: 'x y z', today: '2026-02-26' })).rejects.toMatchObject({
      code: 'WRITE_OFF_BEFORE_PAYOUT',
    })

    // After the payout the arrears can be written off; the contribution credits the advance receivable.
    await prisma.eAjoPayout.update({ where: { eajoMemberId: member.id }, data: { status: 'PAID' } })
    const res = await writeOffCase({ caseId: c.id, staff: owner, reason: 'Uncollectable', today: '2026-02-26' })
    expect(res.writtenOff.toFixed(2)).toBe('10000.00')
    const p = await prisma.eAjoContributionPeriod.findUniqueOrThrow({ where: { id: period.id } })
    expect(p.contributionWrittenOff.toFixed(2)).toBe('10000.00')
    expect(p.contributionPaid.toFixed(2)).toBe('0.00')
    const lines = await journalLinesFor([res.journalEntryId])
    expect(sumBy(lines, LedgerAccountType.EAJO_ADVANCE_RECEIVABLE, 'credit').toFixed(2)).toBe('10000.00')
  })

  it('keeps every journal entry it posted balanced', async () => {
    const entries = await prisma.journalEntry.findMany({
      where: { sourceType: 'RECOVERY' },
      include: { lines: true },
    })
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) {
      const d = e.lines.reduce((s, l) => s.plus(l.debit), D('0'))
      const cr = e.lines.reduce((s, l) => s.plus(l.credit), D('0'))
      expect(d.toFixed(2)).toBe(cr.toFixed(2))
    }
    // Recovery allocations are ordinary, active allocations of RECOVERY payments (unless the payment was reversed, P3-09).
    const allocs = await prisma.paymentAllocation.findMany({
      where: { payment: { source: PaymentSource.RECOVERY, status: PaymentStatus.CONFIRMED } },
      select: { status: true },
    })
    expect(allocs.every((a) => a.status === AllocationStatus.ACTIVE)).toBe(true)
  })
})
