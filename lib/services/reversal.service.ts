/**
 * P3-09 — payment reversal cascade (§2.10, D-13, A-13).
 *
 * A wrongly confirmed payment is reversed in one transaction under the member locks, idempotent
 * per `reversal:{paymentId}`:
 *   1. reversing journal entries for the payment's allocations (newest allocation first); the
 *      originals are never edited; allocations are marked `REVERSED`;
 *   2. every affected period is recomputed from its remaining active allocations;
 *   3. a wallet credit made by the payment is taken back from the *available* wallet first; if the
 *      money was already used, the wallet payments that used it are reversed newest first (which
 *      reopens what they paid); what is still missing goes to `REVERSAL_SHORTFALL_RECEIVABLE`;
 *   4. savings lots are voided and their interest reversed (first-deposit rule, see savings.service);
 *   5. lateness is recalculated for every affected obligation (completed loans / e-ajo participants
 *      are reopened and their guarantees re-reserved);
 *   6. reservations and locks are recomputed; an under-funded one raises a `CapacityBreachAlert`,
 *      nothing is seized;
 *   7. disbursements are not handled here (see disbursement-reversal.service.ts);
 *   8. audit events in the same transaction, member notices after commit.
 *
 * Authority: `PAYMENTS_REVERSE` + step-up (checked by the server action); the OWNER for payments
 * confirmed more than 30 days ago or above `reversalOwnerThreshold` (A-13, owner: ₦500,000; the
 * owner acts alone — no second approver, owner decision 2026-12-02).
 */
import { Prisma } from '@/generated/prisma/client'
import {
  AllocationStatus,
  AllocationTargetType,
  CapacityBreachKind,
  EAjoMemberStatus,
  EAjoPayoutStatus,
  EAjoStatus,
  FeeStatus,
  GuaranteeState,
  GuaranteeType,
  LedgerAccountType,
  LoanStatus,
  ManualCorrectionKind,
  PaymentComponentType,
  PaymentSource,
  PaymentStatus,
  RecoveryFundingSource,
  SavingsStatus,
  SavingsWithdrawalKind,
  StaffTaskStatus,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { roundMoney, toDecimal } from '@/lib/domain/money'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { calculateRequiredGuaranteeSupport, getBorrowerStandaloneLimit } from '@/lib/domain/capacity'
import { instalmentOutstanding, LOAN_REPAYABLE_STATUSES, principalOutstanding } from '@/lib/domain/loan-workflow'
import { postJournalEntry, reverseJournalEntry } from '@/lib/services/ledger.service'
import { onSuspenseMatchedPaymentReversed } from '@/lib/services/reconciliation.service'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { getFeeOutstanding, refreshLoanAfterPayment } from '@/lib/services/loans.service'
import {
  getApplicantLoanExposure,
  getApplicantOwnLoanSupport,
  getEligibleSavingsPrincipal,
  recomputeApplicantLoanReservations,
} from '@/lib/services/loan-capacity.service'
import {
  accrueSavingsPlanInterest,
  findFirstDepositConflicts,
  LotForfeitReason,
  onSavingsAllocationsReversed,
  recalculateSavingsPeriodForfeiture,
  refreshSavingsPeriodStatus,
  SavingsFirstDepositReversalError,
} from '@/lib/services/savings.service'
import { afterEAjoAllocationsChanged, getEAjoParticipantLedgerBalance } from '@/lib/services/eajo.service'
import { recalculateLatenessInTx } from '@/lib/services/lateness.service'

type Tx = Prisma.TransactionClient
type Db = typeof prisma

const ZERO = new Prisma.Decimal(0)
const DAY_MS = 24 * 60 * 60 * 1000

/** A-13: reversals of payments confirmed more than this many days ago need the OWNER. */
export const REVERSAL_OWNER_AGE_DAYS = 30
/** Shortest reversal reason accepted. */
export const MIN_REVERSAL_REASON_LENGTH = 5
/** Wallet payments reopened by a reversal never reverse further wallet credits (depth guard). */
const MAX_CASCADE_DEPTH = 2

export interface ReversalActor {
  id: string
  role: UserRole | string
}

export interface ReversePaymentInput {
  paymentId: string
  reason: string
  actor: ReversalActor
  /** Lagos date of the reversal (tests); defaults to today. */
  today?: string
  now?: Date
}

export interface ReversalNotice {
  recipientId: string
  subject: string
  message: string
  /** P4-02: where the notice leads in the member's dashboard (sub-path, '' = home). */
  memberPath?: string
  /** P4-02: business idempotency key for the outbox. */
  dedupeKey?: string
}

export interface ReversePaymentResult {
  paymentId: string
  paymentNumber: string
  isReplay: boolean
  /** Wallet payments reversed because they spent the reversed wallet credit (newest first). */
  reopenedPaymentIds: string[]
  walletAbsorbed: Prisma.Decimal
  shortfall: Prisma.Decimal
  capacityAlertIds: string[]
  savingsReturnedToPending: string[]
  notices: ReversalNotice[]
}

export interface CascadeContext {
  actorId: string
  reason: string
  today: string
  touchedMembers: Set<string>
  alertSource: { type: string; id: string }
  notices: ReversalNotice[]
}

function naira(d: Prisma.Decimal) {
  return `₦${roundMoney(d).toNumber().toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Who may reverse this payment (A-13): the OWNER always; other `PAYMENTS_REVERSE` staff only for
 * payments confirmed in the last 30 days and of at most `reversalOwnerThreshold`. Pure.
 */
export function reversalNeedsOwner(params: {
  amount: Prisma.Decimal | number
  confirmedAt: Date
  threshold: number
  now?: Date
}): { needsOwner: boolean; tooOld: boolean; aboveThreshold: boolean } {
  const now = params.now ?? new Date()
  const ageDays = (now.getTime() - params.confirmedAt.getTime()) / DAY_MS
  const tooOld = ageDays > REVERSAL_OWNER_AGE_DAYS
  const aboveThreshold = toDecimal(params.amount).gt(params.threshold)
  return { needsOwner: tooOld || aboveThreshold, tooOld, aboveThreshold }
}

function requireReason(reason: string | undefined | null): string {
  const r = (reason ?? '').trim()
  if (r.length < MIN_REVERSAL_REASON_LENGTH) {
    throw new AppError('REASON_REQUIRED', 'Give a reason for the reversal (at least 5 characters).', {
      statusCode: 400,
      fieldErrors: { reason: ['Give a reason (at least 5 characters).'] },
    })
  }
  return r.slice(0, 500)
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function reversePayment(input: ReversePaymentInput, db: Db = prisma): Promise<ReversePaymentResult> {
  const reason = requireReason(input.reason)
  const today = input.today ?? lagosToday()
  const threshold = await getSocietySetting('reversalOwnerThreshold')

  try {
    return await db.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { id: input.paymentId },
        select: { id: true, paymentNumber: true, memberId: true, status: true, totalConfirmedAmount: true, confirmedAt: true },
      })
      if (!payment) throw new AppError('NOT_FOUND', 'Payment not found.', { statusCode: 404 })

      // Idempotent per reversal:{paymentId}: a second request changes nothing.
      if (payment.status === PaymentStatus.REVERSED) {
        return emptyResult(payment, true)
      }

      const authority = reversalNeedsOwner({
        amount: payment.totalConfirmedAmount,
        confirmedAt: payment.confirmedAt,
        threshold,
        now: input.now,
      })
      if (authority.needsOwner && input.actor.role !== UserRole.OWNER) {
        throw new AppError(
          'OWNER_APPROVAL_REQUIRED',
          authority.tooOld
            ? 'This payment was confirmed more than 30 days ago. Only the owner can reverse it.'
            : `Reversals above ${naira(new Prisma.Decimal(threshold))} need the owner.`,
          { statusCode: 403 },
        )
      }

      const lockIds = await membersToLock(tx, payment.id, payment.memberId)
      await lockMembers(tx, lockIds)
      const capacityBefore = await snapshotCapacity(tx, lockIds)
      // Re-read under the lock: a concurrent reversal may have finished first.
      const locked = await tx.payment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true } })
      if (locked.status === PaymentStatus.REVERSED) return emptyResult(payment, true)

      const ctx: CascadeContext = {
        actorId: input.actor.id,
        reason,
        today,
        touchedMembers: new Set([payment.memberId]),
        alertSource: { type: 'PAYMENT_REVERSAL', id: payment.id },
        notices: [],
      }
      const res = await reversePaymentInTx(tx, payment.id, ctx, 0)
      const capacityAlertIds = await checkCapacityAfterChange(tx, [...ctx.touchedMembers], ctx, capacityBefore)

      ctx.notices.unshift({
        recipientId: payment.memberId,
        subject: `Payment ${payment.paymentNumber} reversed`,
        memberPath: 'wallet',
        dedupeKey: `payment-reversed:${payment.id}`,
        message:
          `Your payment ${payment.paymentNumber} of ${naira(payment.totalConfirmedAmount)} was reversed by the cooperative. ` +
          `Reason: ${reason}. ` +
          (res.shortfall.gt(0)
            ? `${naira(res.shortfall)} of it had already been used or withdrawn from your wallet and is now owed to the cooperative; staff will contact you. `
            : '') +
          'Anything it paid is due again.',
      })

      return { ...res, capacityAlertIds, notices: ctx.notices, isReplay: false }
    })
  } catch (error) {
    if (error instanceof SavingsFirstDepositReversalError) {
      // §2.10 step 4: the reversal is refused; the OWNER gets a manual-correction task (outside
      // the rolled-back transaction).
      await raiseFirstDepositTasks(db, { paymentId: input.paymentId, savingsIds: error.savingsIds, actorId: input.actor.id, reason })
    }
    throw error
  }
}

function emptyResult(payment: { id: string; paymentNumber: string }, isReplay: boolean): ReversePaymentResult {
  return {
    paymentId: payment.id,
    paymentNumber: payment.paymentNumber,
    isReplay,
    reopenedPaymentIds: [],
    walletAbsorbed: ZERO,
    shortfall: ZERO,
    capacityAlertIds: [],
    savingsReturnedToPending: [],
    notices: [],
  }
}

/**
 * Everyone whose state a reversal may change, locked once up front in a fixed order: the member,
 * members whose savings funded a recovery payment, and guarantors of the member's loans/e-ajo.
 */
async function membersToLock(tx: Tx, paymentId: string, memberId: string): Promise<string[]> {
  const ids = new Set([memberId])
  const fundings = await tx.recoveryFunding.findMany({ where: { paymentId }, select: { payerId: true } })
  for (const f of fundings) ids.add(f.payerId)
  const guarantors = await tx.guaranteeReservation.findMany({
    where: { applicantId: memberId },
    select: { guarantorId: true },
  })
  for (const g of guarantors) ids.add(g.guarantorId)
  return [...ids]
}

// ---------------------------------------------------------------------------
// The cascade for one payment (caller holds the locks)
// ---------------------------------------------------------------------------

async function reversePaymentInTx(
  tx: Tx,
  paymentId: string,
  ctx: CascadeContext,
  depth: number,
): Promise<Omit<ReversePaymentResult, 'capacityAlertIds' | 'notices' | 'isReplay'>> {
  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { allocations: { where: { status: AllocationStatus.ACTIVE }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } },
  })
  if (payment.status === PaymentStatus.REVERSED) {
    return { ...emptyResult(payment, true) }
  }

  // Refuse early, before anything moves (savings first-deposit rule, §2.10 step 4).
  const conflicts = await findFirstDepositConflicts(tx, payment.id)
  if (conflicts.length > 0) throw new SavingsFirstDepositReversalError(conflicts)

  const allocations = payment.allocations
  const walletCredit = roundMoney(
    allocations
      .filter((a) => a.targetType === AllocationTargetType.WALLET)
      .reduce((s, a) => s.plus(a.amount), ZERO),
  )

  // 3 (prepared first). Take the wallet credit back from the available wallet; reopen the wallet
  // payments that used it (newest first) while the wallet is short.
  const reopenedPaymentIds: string[] = []
  let available = ZERO
  if (walletCredit.gt(0)) {
    available = (await getWalletSummary(payment.memberId, tx)).availableBalance
    if (available.lt(walletCredit) && depth < MAX_CASCADE_DEPTH) {
      const walletRecoveryIds = await walletRecoveryPaymentIds(tx, payment.memberId)
      const consumers = await tx.payment.findMany({
        where: {
          memberId: payment.memberId,
          status: PaymentStatus.CONFIRMED,
          id: { not: payment.id },
          confirmedAt: { gte: payment.confirmedAt },
          OR: [{ source: PaymentSource.WALLET }, { id: { in: walletRecoveryIds } }],
        },
        orderBy: [{ confirmedAt: 'desc' }, { paymentNumber: 'desc' }],
        select: { id: true },
      })
      for (const c of consumers) {
        if (available.gte(walletCredit)) break
        await reversePaymentInTx(tx, c.id, { ...ctx, reason: `Reopened: it was paid with wallet money from reversed payment ${payment.paymentNumber}. ${ctx.reason}` }, depth + 1)
        reopenedPaymentIds.push(c.id)
        available = (await getWalletSummary(payment.memberId, tx)).availableBalance
      }
    }
  }
  const walletAbsorbed = roundMoney(Prisma.Decimal.min(walletCredit, Prisma.Decimal.max(ZERO, available)))
  const shortfall = roundMoney(walletCredit.minus(walletAbsorbed))

  // 1. Reversing journal entries, newest allocation first; originals stay untouched.
  const journalIds: string[] = []
  for (const a of allocations) {
    if (a.journalEntryId && !journalIds.includes(a.journalEntryId)) journalIds.push(a.journalEntryId)
  }
  if (journalIds.length === 0) {
    const legacy = await tx.journalEntry.findMany({
      where: { sourceId: payment.id, sourceType: { in: ['PAYMENT', 'WALLET_APPLICATION'] }, reversalOfId: null },
      orderBy: { postedAt: 'desc' },
      select: { id: true },
    })
    journalIds.push(...legacy.map((j) => j.id))
  }
  const reversalDate = parseDateOnly(ctx.today)
  for (let i = 0; i < journalIds.length; i++) {
    const already = await tx.journalEntry.findFirst({ where: { reversalOfId: journalIds[i] }, select: { id: true } })
    if (already) continue
    await reverseJournalEntry(tx, {
      originalJournalEntryId: journalIds[i],
      idempotencyKey: i === 0 ? `reversal:${payment.id}` : `reversal:${payment.id}:${i + 1}`,
      reason: ctx.reason,
      postedById: ctx.actorId,
      effectiveDate: reversalDate,
    })
  }

  // 3 (posting). The part of the wallet credit that was already spent becomes a receivable.
  if (shortfall.gt(0)) {
    await postJournalEntry(tx, {
      sourceType: 'PAYMENT_REVERSAL',
      sourceId: payment.id,
      idempotencyKey: `reversal-shortfall:${payment.id}`,
      description: `Reversal shortfall on ${payment.paymentNumber}: wallet credit already used or withdrawn`,
      effectiveDate: reversalDate,
      postedById: ctx.actorId,
      reason: ctx.reason,
      lines: [
        {
          accountType: LedgerAccountType.REVERSAL_SHORTFALL_RECEIVABLE,
          debit: shortfall,
          credit: 0,
          memberId: payment.memberId,
          accountRefType: 'PAYMENT',
          accountRefId: payment.id,
        },
        {
          accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY,
          debit: 0,
          credit: shortfall,
          memberId: payment.memberId,
          accountRefType: 'WALLET',
          accountRefId: payment.memberId,
        },
      ],
    })
    await recordAuditEvent(
      {
        actorId: ctx.actorId,
        affectedUserId: payment.memberId,
        action: AuditAction.PAYMENT_REVERSAL_SHORTFALL,
        entityType: 'Payment',
        entityId: payment.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          walletCredit: walletCredit.toFixed(2),
          walletAbsorbed: walletAbsorbed.toFixed(2),
          shortfall: shortfall.toFixed(2),
          reopenedPaymentIds,
        },
      },
      tx,
    )
  }

  // 2. Period balances follow the remaining active allocations.
  const now = new Date()
  for (const a of allocations) {
    if (!a.periodId) continue
    if (a.targetType === AllocationTargetType.LOAN) {
      const field =
        a.componentType === PaymentComponentType.PENALTY
          ? 'penaltyPaid'
          : a.componentType === PaymentComponentType.INTEREST
            ? 'interestPaid'
            : a.componentType === PaymentComponentType.PRINCIPAL
              ? 'principalPaid'
              : null
      if (field) await tx.loanInstalment.update({ where: { id: a.periodId }, data: { [field]: { decrement: a.amount } } })
    } else if (a.targetType === AllocationTargetType.EAJO) {
      await tx.eAjoContributionPeriod.update({
        where: { id: a.periodId },
        data:
          a.componentType === PaymentComponentType.PENALTY
            ? { penaltyPaid: { decrement: a.amount } }
            : { contributionPaid: { decrement: a.amount } },
      })
    }
  }
  await tx.paymentAllocation.updateMany({
    where: { paymentId: payment.id, status: AllocationStatus.ACTIVE },
    data: { status: AllocationStatus.REVERSED, reversedAt: now },
  })

  // Fees paid by the payment are owed again.
  for (const feeId of new Set(allocations.filter((a) => a.targetType === AllocationTargetType.FEE).map((a) => a.targetId))) {
    const { fee, outstanding } = await getFeeOutstanding(tx, feeId)
    if (fee.status === FeeStatus.PAID && outstanding.gt(0)) {
      await tx.feeAssessment.update({ where: { id: fee.id }, data: { status: FeeStatus.PENDING, paymentAllocationId: null } })
    }
  }

  // 4. Savings lots (refuses first deposits with later lots; returns a plan with only this deposit to PENDING).
  const savingsRes = await onSavingsAllocationsReversed(tx, {
    paymentId: payment.id,
    memberId: payment.memberId,
    actorId: ctx.actorId,
    reason: ctx.reason,
  })

  // Recovery payments: give back the savings and guarantee capacity they used.
  if (payment.source === PaymentSource.RECOVERY) {
    await reverseRecoveryFundings(tx, payment, ctx)
  }
  // Deposit-funded payments (P3-10): the journal reversal put the money back in suspense; reopen the deposit.
  if (payment.source === PaymentSource.SUSPENSE_MATCH) {
    await onSuspenseMatchedPaymentReversed(tx, { paymentId: payment.id, actorId: ctx.actorId, reason: ctx.reason })
  }

  await transition(tx.payment, payment.id, PaymentStatus.CONFIRMED, {
    status: PaymentStatus.REVERSED,
    reversedAt: now,
    reversedById: ctx.actorId,
    reversalReason: ctx.reason,
  })

  // 5. Recompute statuses and lateness of everything the payment touched.
  const loanIds = [...new Set(allocations.filter((a) => a.targetType === AllocationTargetType.LOAN).map((a) => a.targetId))]
  const eajoIds = [...new Set(allocations.filter((a) => a.targetType === AllocationTargetType.EAJO).map((a) => a.targetId))]
  const savingsIds = [
    ...new Set(allocations.filter((a) => a.targetType === AllocationTargetType.SAVINGS).map((a) => a.targetId)),
  ].filter((id) => !savingsRes.returnedToPending.includes(id))

  for (const loanId of loanIds) {
    await reopenCompletedLoan(tx, loanId, ctx)
    await refreshLoanAfterPayment(tx, loanId, { actorId: ctx.actorId, today: ctx.today })
    await recalculateLatenessInTx(tx, { obligationType: 'LOAN', obligationId: loanId, asOf: ctx.today, actorId: ctx.actorId })
  }
  if (loanIds.length > 0) await regrowApplicantLoanReservations(tx, payment.memberId, ctx)
  for (const eajoId of eajoIds) {
    await reopenCompletedEAjoParticipant(tx, eajoId, ctx)
    await normaliseEAjoParticipantAccounts(tx, eajoId, payment.id, ctx)
    await afterEAjoAllocationsChanged(tx, [eajoId], { actorId: ctx.actorId, today: ctx.today })
    await recalculateLatenessInTx(tx, { obligationType: 'EAJO', obligationId: eajoId, asOf: ctx.today, actorId: ctx.actorId })
  }
  for (const savingsId of savingsIds) {
    await recalculateLatenessInTx(tx, { obligationType: 'SAVINGS', obligationId: savingsId, asOf: ctx.today, actorId: ctx.actorId })
  }

  await recordAuditEvent(
    {
      actorId: ctx.actorId,
      affectedUserId: payment.memberId,
      action: AuditAction.PAYMENT_REVERSED,
      entityType: 'Payment',
      entityId: payment.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: PaymentStatus.CONFIRMED },
      afterState: { status: PaymentStatus.REVERSED },
      metadata: {
        paymentNumber: payment.paymentNumber,
        source: payment.source,
        amount: payment.totalConfirmedAmount.toFixed(2),
        reversalReason: ctx.reason,
        allocations: allocations.length,
        walletCredit: walletCredit.toFixed(2),
        walletAbsorbed: walletAbsorbed.toFixed(2),
        shortfall: shortfall.toFixed(2),
        reopenedPaymentIds,
        cascadeDepth: depth,
        savingsReturnedToPending: savingsRes.returnedToPending,
      },
    },
    tx,
  )

  return {
    paymentId: payment.id,
    paymentNumber: payment.paymentNumber,
    reopenedPaymentIds,
    walletAbsorbed,
    shortfall,
    savingsReturnedToPending: savingsRes.returnedToPending,
  }
}

/** Recovery payments that took money from the member's wallet (one payment per waterfall step). */
async function walletRecoveryPaymentIds(tx: Tx, memberId: string): Promise<string[]> {
  const rows = await tx.recoveryFunding.findMany({
    where: { payerId: memberId, source: RecoveryFundingSource.WALLET, reversedAt: null, paymentId: { not: null } },
    select: { paymentId: true },
  })
  return rows.map((r) => r.paymentId as string)
}

// ---------------------------------------------------------------------------
// Recovery payments (P3-06B hand-over)
// ---------------------------------------------------------------------------

async function reverseRecoveryFundings(
  tx: Tx,
  payment: { id: string; memberId: string; totalConfirmedAmount: Prisma.Decimal },
  ctx: CascadeContext,
) {
  const fundings = await tx.recoveryFunding.findMany({ where: { paymentId: payment.id, reversedAt: null } })
  if (fundings.length === 0) return
  const now = new Date()
  await tx.recoveryFunding.updateMany({ where: { id: { in: fundings.map((f) => f.id) } }, data: { reversedAt: now } })

  // (a) savings steps: restore the plan balance (and a plan the recovery closed) and the lot's interest.
  const perPlan = new Map<string, Prisma.Decimal>()
  for (const f of fundings) {
    ctx.touchedMembers.add(f.payerId)
    if (f.savingsId) perPlan.set(f.savingsId, (perPlan.get(f.savingsId) ?? ZERO).plus(f.amount))
  }
  for (const [savingsId, amount] of perPlan) {
    const plan = await tx.savings.findUniqueOrThrow({ where: { id: savingsId } })
    const reopen = plan.status === SavingsStatus.WITHDRAWN && plan.withdrawalKind === SavingsWithdrawalKind.RECOVERY
    const reopenTo =
      plan.maturityDate && parseDateOnly(ctx.today).getTime() >= plan.maturityDate.getTime()
        ? SavingsStatus.MATURED
        : SavingsStatus.ACTIVE
    await transition(tx.savings, plan.id, plan.status, {
      currentBalance: roundMoney(plan.currentBalance.plus(amount)),
      ...(reopen ? { status: reopenTo, withdrawalKind: null, withdrawnAt: null } : {}),
    })
    await recordAuditEvent(
      {
        actorId: ctx.actorId,
        affectedUserId: plan.userId,
        action: AuditAction.RECOVERY_FUNDING_REVERSED,
        entityType: 'Savings',
        entityId: plan.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: plan.status, currentBalance: plan.currentBalance.toFixed(2) },
        afterState: {
          status: reopen ? reopenTo : plan.status,
          currentBalance: roundMoney(plan.currentBalance.plus(amount)).toFixed(2),
        },
        metadata: { paymentId: payment.id, amount: roundMoney(amount).toFixed(2) },
      },
      tx,
    )
  }
  // ASSUMPTION (OQ-27): a reversed recovery was a mistake, so the lot's interest is restored —
  // unless another, still active recovery also used the lot. The period-lateness rule then
  // decides again whether the lot earns interest, and missed accruals are re-posted back-dated.
  const restoredPlans = new Map<string, string[]>()
  for (const f of fundings) {
    if (!f.savingsLotId || !f.interestForfeited) continue
    const lot = await tx.savingsLot.findUnique({ where: { id: f.savingsLotId } })
    if (!lot || lot.voidedAt || lot.forfeitReason !== LotForfeitReason.RECOVERY) continue
    const stillUsed = await tx.recoveryFunding.count({
      where: { savingsLotId: lot.id, reversedAt: null, interestForfeited: true },
    })
    if (stillUsed > 0) continue
    await tx.savingsLot.update({
      where: { id: lot.id },
      data: { interestBearing: true, forfeitedAt: null, forfeitReason: null },
    })
    if (lot.savingsPeriodId) {
      await recalculateSavingsPeriodForfeiture(tx, lot.savingsPeriodId, ctx.today, ctx.actorId)
      await refreshSavingsPeriodStatus(tx, lot.savingsPeriodId, ctx.today)
    }
    restoredPlans.set(lot.savingsId, [...(restoredPlans.get(lot.savingsId) ?? []), lot.id])
  }
  for (const [savingsId, lotIds] of restoredPlans) {
    await accrueSavingsPlanInterest(tx, savingsId, ctx.today, ctx.actorId, { lotIds })
  }

  // (b) guarantor stage: the guarantee gives back what was used (e-ajo reservations are
  // recomputed by refreshEAjoParticipant from the active fundings).
  const perReservation = new Map<string, Prisma.Decimal>()
  for (const f of fundings) {
    if (f.source === RecoveryFundingSource.GUARANTOR_SAVINGS && f.guaranteeReservationId) {
      perReservation.set(f.guaranteeReservationId, (perReservation.get(f.guaranteeReservationId) ?? ZERO).plus(f.amount))
    }
  }
  for (const [reservationId, amount] of perReservation) {
    const r = await tx.guaranteeReservation.findUniqueOrThrow({ where: { id: reservationId } })
    if (r.guaranteeType !== GuaranteeType.LOAN || r.state !== GuaranteeState.CONSENTED) continue
    const restored = roundMoney(Prisma.Decimal.min(r.consentedAmount, r.reservedAmount.plus(amount)))
    await tx.guaranteeReservation.update({ where: { id: r.id }, data: { reservedAmount: restored } })
    await recordAuditEvent(
      {
        actorId: ctx.actorId,
        affectedUserId: r.guarantorId,
        action: AuditAction.GUARANTEE_RERESERVED,
        entityType: 'GuaranteeReservation',
        entityId: r.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { reservedAmount: r.reservedAmount.toFixed(2) },
        afterState: { reservedAmount: restored.toFixed(2) },
        metadata: { paymentId: payment.id, reason: 'Recovery payment reversed' },
      },
      tx,
    )
  }

  // (c) the case total follows; the recovery job reopens a CLOSED_PAID case on its next run.
  for (const caseId of new Set(fundings.map((f) => f.caseId))) {
    const sum = fundings.filter((f) => f.caseId === caseId).reduce((s, f) => s.plus(f.amount), ZERO)
    const c = await tx.recoveryCase.findUniqueOrThrow({ where: { id: caseId } })
    await tx.recoveryCase.update({
      where: { id: caseId },
      data: { totalRecovered: roundMoney(Prisma.Decimal.max(ZERO, c.totalRecovered.minus(sum))) },
    })
  }
  for (const f of fundings) {
    if (f.payerId !== payment.memberId) {
      ctx.notices.push({
        recipientId: f.payerId,
        subject: 'A recovery from your savings was reversed',
        memberPath: f.source === RecoveryFundingSource.WALLET ? 'wallet' : 'savings',
        dedupeKey: `recovery-funding-reversed:${payment.id}:${f.payerId}`,
        message: `${naira(f.amount)} taken from your ${f.source === RecoveryFundingSource.WALLET ? 'wallet' : 'savings'} to settle another member's overdue debt was returned to you. Reason: ${ctx.reason}.`,
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Reopening completed obligations (P3-04 / P3-05 hand-over)
// ---------------------------------------------------------------------------

/** A COMPLETED loan that owes money again goes back to ACTIVE and its released guarantees are held again. */
async function reopenCompletedLoan(tx: Tx, loanId: string, ctx: CascadeContext) {
  const loan = await tx.loan.findUniqueOrThrow({ where: { id: loanId }, include: { instalments: true } })
  if (loan.status !== LoanStatus.COMPLETED) return
  const owed = loan.instalments.some((i) => instalmentOutstanding(i).total.gt(0))
  if (!owed) return
  await transition(tx.loan, loan.id, LoanStatus.COMPLETED, {
    status: LoanStatus.ACTIVE,
    completedAt: null,
    actualRepaymentDate: null,
  })
  await recordAuditEvent(
    {
      actorId: ctx.actorId,
      affectedUserId: loan.userId,
      action: AuditAction.LOAN_REOPENED,
      entityType: 'Loan',
      entityId: loan.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: LoanStatus.COMPLETED },
      afterState: { status: LoanStatus.ACTIVE },
      metadata: { reason: ctx.reason },
    },
    tx,
  )

  // Guarantees released by completion are held again for what the guarantee must still cover.
  // Nothing is taken: if the guarantor's savings no longer cover it, a capacity alert is raised.
  const principal = principalOutstanding(loan.approvedAmount ?? loan.requestedAmount, loan.instalments)
  const savings = await getEligibleSavingsPrincipal(loan.userId, tx)
  const otherExposure = await getApplicantLoanExposure(loan.userId, tx, loan.id)
  const otherSupport = await getApplicantOwnLoanSupport(loan.userId, tx, loan.id)
  let needed = Prisma.Decimal.max(
    ZERO,
    calculateRequiredGuaranteeSupport(otherExposure.plus(principal), getBorrowerStandaloneLimit(savings)).minus(otherSupport),
  )
  const released = await tx.guaranteeReservation.findMany({
    where: { loanId: loan.id, state: GuaranteeState.RELEASED, consentedAt: { not: null } },
    orderBy: { createdAt: 'asc' },
  })
  for (const r of released) {
    if (loan.completedAt && r.releasedAt && r.releasedAt.getTime() < loan.completedAt.getTime() - 60_000) continue
    const amount = roundMoney(Prisma.Decimal.min(r.consentedAmount, needed))
    needed = Prisma.Decimal.max(ZERO, needed.minus(amount))
    await tx.guaranteeReservation.update({
      where: { id: r.id },
      data: { state: GuaranteeState.CONSENTED, reservedAmount: amount, releasedAt: null },
    })
    ctx.touchedMembers.add(r.guarantorId)
    await recordAuditEvent(
      {
        actorId: ctx.actorId,
        affectedUserId: r.guarantorId,
        action: AuditAction.GUARANTEE_RERESERVED,
        entityType: 'GuaranteeReservation',
        entityId: r.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { state: GuaranteeState.RELEASED, reservedAmount: '0.00' },
        afterState: { state: GuaranteeState.CONSENTED, reservedAmount: amount.toFixed(2) },
        metadata: { loanId: loan.id, reason: 'Loan reopened by a payment reversal' },
      },
      tx,
    )
    ctx.notices.push({
      recipientId: r.guarantorId,
      subject: 'A loan you guarantee is open again',
      memberPath: 'guarantees',
      dedupeKey: `guarantee-reheld:${r.id}:${ctx.alertSource.id}`,
      message: `A repayment on a loan you guarantee was reversed, so the loan is open again and ${naira(amount)} of your savings is held for the guarantee.`,
    })
  }
}

/**
 * A COMPLETED e-ajo participant that owes again, or whose payout is no longer PAID (payout
 * reversed), goes back to ACTIVE; its released guarantee is held again.
 */
export async function reopenCompletedEAjoParticipant(tx: Tx, eajoMemberId: string, ctx: CascadeContext) {
  const m = await tx.eAjoMember.findUniqueOrThrow({
    where: { id: eajoMemberId },
    include: { contributionPeriods: true, payout: { select: { status: true } } },
  })
  if (m.status !== EAjoMemberStatus.COMPLETED) return
  const owed = m.contributionPeriods.some((p) =>
    toDecimal(p.contributionDue)
      .minus(p.contributionPaid)
      .minus(p.contributionWrittenOff)
      .plus(toDecimal(p.penaltyAssessed).minus(p.penaltyWaived).minus(p.penaltyPaid))
      .gt(0),
  )
  if (!owed && m.payout?.status === EAjoPayoutStatus.PAID) return
  await transition(tx.eAjoMember, m.id, EAjoMemberStatus.COMPLETED, { status: EAjoMemberStatus.ACTIVE, completedAt: null })
  const group = await tx.eAjoGroup.findUnique({ where: { id: m.groupId } })
  if (group?.status === EAjoStatus.COMPLETED) {
    await transition(tx.eAjoGroup, group.id, EAjoStatus.COMPLETED, { status: EAjoStatus.ACTIVE, completedAt: null })
  }
  const released = await tx.guaranteeReservation.findMany({
    where: { eajoMemberId: m.id, state: GuaranteeState.RELEASED, consentedAt: { not: null } },
  })
  for (const r of released) {
    // refreshEAjoParticipant sets the amount from the advance still unsecured.
    await tx.guaranteeReservation.update({ where: { id: r.id }, data: { state: GuaranteeState.CONSENTED, releasedAt: null } })
    ctx.touchedMembers.add(r.guarantorId)
  }
  await recordAuditEvent(
    {
      actorId: ctx.actorId,
      affectedUserId: m.userId,
      action: AuditAction.EAJO_PARTICIPANT_REOPENED,
      entityType: 'EAjoMember',
      entityId: m.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: EAjoMemberStatus.COMPLETED },
      afterState: { status: EAjoMemberStatus.ACTIVE },
      metadata: { reason: ctx.reason, guaranteesReheld: released.length },
    },
    tx,
  )
}

/**
 * Keeps an e-ajo participant's contribution liability and advance receivable consistent after a
 * reversal (P3-05 hand-over): before the payout is PAID contributions sit in the liability; after
 * it, they settle the advance. A reversed pre-payout contribution after the payout therefore
 * increases the advance receivable rather than pushing the (already paid out) liability negative;
 * the opposite move applies when a payout was reversed. Idempotent per payment and participant.
 */
export async function normaliseEAjoParticipantAccounts(
  tx: Tx,
  eajoMemberId: string,
  sourceId: string,
  ctx: { actorId: string; today: string; reason: string },
) {
  const m = await tx.eAjoMember.findUniqueOrThrow({ where: { id: eajoMemberId }, include: { payout: true } })
  const paid = m.payout?.status === EAjoPayoutStatus.PAID
  const liability = await getEAjoParticipantLedgerBalance(tx, m.id, LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY)
  // Advance receivable is an asset: debit balance = debits − credits.
  const advance = (await getEAjoParticipantLedgerBalance(tx, m.id, LedgerAccountType.EAJO_ADVANCE_RECEIVABLE)).negated()
  let amount = ZERO
  let toAdvance = false
  if (paid && liability.lt(0)) {
    amount = liability.negated()
    toAdvance = true
  } else if (!paid && advance.lt(0)) {
    amount = advance.negated()
  }
  amount = roundMoney(amount)
  if (amount.lte(0)) return
  await postJournalEntry(tx, {
    sourceType: 'PAYMENT_REVERSAL',
    sourceId,
    idempotencyKey: `reversal-eajo-reclass:${sourceId}:${m.id}`,
    description: toAdvance
      ? 'E-ajo: reversed contribution after payout is owed as advance'
      : 'E-ajo: contributions held again after payout reversal',
    effectiveDate: parseDateOnly(ctx.today),
    postedById: ctx.actorId,
    reason: ctx.reason,
    lines: [
      {
        accountType: LedgerAccountType.EAJO_ADVANCE_RECEIVABLE,
        debit: toAdvance ? amount : 0,
        credit: toAdvance ? 0 : amount,
        memberId: m.userId,
        accountRefType: 'EAJO',
        accountRefId: m.id,
      },
      {
        accountType: LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY,
        debit: toAdvance ? 0 : amount,
        credit: toAdvance ? amount : 0,
        memberId: m.userId,
        accountRefType: 'EAJO',
        accountRefId: m.id,
      },
    ],
  })
}

// ---------------------------------------------------------------------------
// Capacity (§2.10 step 6): alert, never seize
// ---------------------------------------------------------------------------

/**
 * A reversal can raise a borrower's principal exposure again (a repayment is undone). Repayments
 * trimmed the loan guarantees (recomputeApplicantLoanReservations), so the guarantees still in
 * force are held again, in approval order, up to what each guarantor consented to less what was
 * already taken from them in recovery. Nothing is taken; a gap left over raises an alert.
 */
async function regrowApplicantLoanReservations(tx: Tx, applicantId: string, ctx: CascadeContext) {
  const savings = await getEligibleSavingsPrincipal(applicantId, tx)
  const exposure = await getApplicantLoanExposure(applicantId, tx)
  let remaining = calculateRequiredGuaranteeSupport(exposure, getBorrowerStandaloneLimit(savings))
  const reservations = await tx.guaranteeReservation.findMany({
    where: {
      applicantId,
      guaranteeType: GuaranteeType.LOAN,
      state: GuaranteeState.CONSENTED,
      loan: { status: { in: [...LOAN_REPAYABLE_STATUSES] } },
    },
    include: { loan: { select: { approvedAt: true, createdAt: true } } },
  })
  reservations.sort((a, b) => {
    const ta = (a.loan?.approvedAt ?? a.loan?.createdAt ?? a.createdAt).getTime()
    const tb = (b.loan?.approvedAt ?? b.loan?.createdAt ?? b.createdAt).getTime()
    return ta - tb || a.id.localeCompare(b.id)
  })
  for (const r of reservations) {
    const used = await tx.recoveryFunding.aggregate({
      where: { guaranteeReservationId: r.id, reversedAt: null },
      _sum: { amount: true },
    })
    const cap = Prisma.Decimal.max(ZERO, r.consentedAmount.minus(used._sum.amount ?? ZERO))
    const keep = roundMoney(Prisma.Decimal.min(cap, remaining))
    remaining = Prisma.Decimal.max(ZERO, remaining.minus(keep))
    if (keep.gt(r.reservedAmount)) {
      await tx.guaranteeReservation.update({ where: { id: r.id }, data: { reservedAmount: keep } })
      ctx.touchedMembers.add(r.guarantorId)
      await recordAuditEvent(
        {
          actorId: ctx.actorId,
          affectedUserId: r.guarantorId,
          action: AuditAction.GUARANTEE_RERESERVED,
          entityType: 'GuaranteeReservation',
          entityId: r.id,
          outcome: AuditOutcome.SUCCESS,
          beforeState: { reservedAmount: r.reservedAmount.toFixed(2) },
          afterState: { reservedAmount: keep.toFixed(2) },
          metadata: { loanId: r.loanId, reason: 'Loan repayment reversed' },
        },
        tx,
      )
    }
  }
}

export interface CapacitySnapshot {
  /** Borrower: guarantee support required but not held (own savings no longer cover the loans). */
  loanSupportGap: Prisma.Decimal
  loanSupportRequired: Prisma.Decimal
  loanSupportHeld: Prisma.Decimal
  /** Guarantor: reservations held beyond their eligible savings. */
  guarantorGap: Prisma.Decimal
  guarantorReserved: Prisma.Decimal
  guarantorSavings: Prisma.Decimal
}

/** Read-only capacity position of one member (§2.1). */
export async function getCapacitySnapshot(tx: Tx | Db, memberId: string): Promise<CapacitySnapshot> {
  const savings = await getEligibleSavingsPrincipal(memberId, tx)
  const exposure = await getApplicantLoanExposure(memberId, tx)
  const required = roundMoney(calculateRequiredGuaranteeSupport(exposure, getBorrowerStandaloneLimit(savings)))
  const held = await getApplicantOwnLoanSupport(memberId, tx)
  const holding = await tx.guaranteeReservation.aggregate({
    where: { guarantorId: memberId, state: { in: [GuaranteeState.CONSENTED, GuaranteeState.AWAITING_RECONSENT] } },
    _sum: { reservedAmount: true },
  })
  const reserved = roundMoney(holding._sum.reservedAmount ?? ZERO)
  return {
    loanSupportGap: roundMoney(Prisma.Decimal.max(ZERO, required.minus(held))),
    loanSupportRequired: required,
    loanSupportHeld: held,
    guarantorGap: roundMoney(Prisma.Decimal.max(ZERO, reserved.minus(savings))),
    guarantorReserved: reserved,
    guarantorSavings: roundMoney(savings),
  }
}

export async function snapshotCapacity(tx: Tx, memberIds: string[]): Promise<Map<string, CapacitySnapshot>> {
  const map = new Map<string, CapacitySnapshot>()
  for (const id of [...new Set(memberIds)]) map.set(id, await getCapacitySnapshot(tx, id))
  return map
}

/**
 * After a reversal changed members' savings or reopened guarantees: trims reservations no longer
 * needed and raises a `CapacityBreachAlert` (idempotent per source, member and kind) where a lock
 * or reservation is now under-funded **and** worse than before the change (`before`). Nothing is
 * seized. Returns the ids of alerts raised now.
 */
export async function checkCapacityAfterChange(
  tx: Tx,
  memberIds: string[],
  ctx: { actorId: string; alertSource: { type: string; id: string } },
  before: Map<string, CapacitySnapshot> = new Map(),
): Promise<string[]> {
  const raised: string[] = []
  for (const memberId of [...new Set(memberIds)].sort()) {
    await recomputeApplicantLoanReservations(tx, memberId)
    const now = await getCapacitySnapshot(tx, memberId)
    const prev = before.get(memberId)
    if (now.loanSupportGap.gt(prev?.loanSupportGap ?? ZERO)) {
      const id = await raiseAlert(tx, {
        kind: CapacityBreachKind.LOAN_SUPPORT_UNCOVERED,
        memberId,
        required: now.loanSupportRequired,
        available: now.loanSupportHeld,
        shortfall: now.loanSupportGap,
        ctx,
      })
      if (id) raised.push(id)
    }
    if (now.guarantorGap.gt(prev?.guarantorGap ?? ZERO)) {
      const id = await raiseAlert(tx, {
        kind: CapacityBreachKind.GUARANTOR_UNDERFUNDED,
        memberId,
        required: now.guarantorReserved,
        available: now.guarantorSavings,
        shortfall: now.guarantorGap,
        ctx,
      })
      if (id) raised.push(id)
    }
  }
  return raised
}

async function raiseAlert(
  tx: Tx,
  p: {
    kind: CapacityBreachKind
    memberId: string
    required: Prisma.Decimal
    available: Prisma.Decimal
    shortfall: Prisma.Decimal
    ctx: { actorId: string; alertSource: { type: string; id: string } }
  },
): Promise<string | null> {
  const idempotencyKey = `capacity-breach:${p.ctx.alertSource.id}:${p.memberId}:${p.kind}`
  const existing = await tx.capacityBreachAlert.findUnique({ where: { idempotencyKey } })
  if (existing) return null
  const alert = await tx.capacityBreachAlert.create({
    data: {
      kind: p.kind,
      memberId: p.memberId,
      sourceType: p.ctx.alertSource.type,
      sourceId: p.ctx.alertSource.id,
      requiredAmount: roundMoney(Prisma.Decimal.max(ZERO, p.required)),
      availableAmount: roundMoney(Prisma.Decimal.max(ZERO, p.available)),
      shortfall: roundMoney(p.shortfall),
      idempotencyKey,
    },
  })
  await recordAuditEvent(
    {
      actorId: p.ctx.actorId,
      affectedUserId: p.memberId,
      action: AuditAction.CAPACITY_BREACH_RAISED,
      entityType: 'CapacityBreachAlert',
      entityId: alert.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        kind: p.kind,
        sourceType: p.ctx.alertSource.type,
        sourceId: p.ctx.alertSource.id,
        shortfall: alert.shortfall.toFixed(2),
      },
    },
    tx,
  )
  return alert.id
}

// ---------------------------------------------------------------------------
// OWNER manual-correction tasks (§2.10 step 4)
// ---------------------------------------------------------------------------

async function raiseFirstDepositTasks(
  db: Db,
  params: { paymentId: string; savingsIds: string[]; actorId: string; reason: string },
) {
  const payment = await db.payment.findUnique({ where: { id: params.paymentId }, select: { id: true, memberId: true } })
  if (!payment) return
  const key = `${ManualCorrectionKind.SAVINGS_FIRST_DEPOSIT_REVERSAL}:${payment.id}`
  await db.$transaction(async (tx) => {
    const existing = await tx.manualCorrectionTask.findUnique({ where: { idempotencyKey: key } })
    if (existing?.status === StaffTaskStatus.OPEN) return
    const task = existing
      ? await tx.manualCorrectionTask.update({
          where: { id: existing.id },
          data: {
            status: StaffTaskStatus.OPEN,
            requestedById: params.actorId,
            reason: params.reason,
            resolvedAt: null,
            resolvedById: null,
            resolutionNote: null,
          },
        })
      : await tx.manualCorrectionTask.create({
          data: {
            kind: ManualCorrectionKind.SAVINGS_FIRST_DEPOSIT_REVERSAL,
            paymentId: payment.id,
            memberId: payment.memberId,
            savingsId: params.savingsIds[0] ?? null,
            requestedById: params.actorId,
            reason: params.reason,
            idempotencyKey: key,
          },
        })
    await recordAuditEvent(
      {
        actorId: params.actorId,
        affectedUserId: payment.memberId,
        action: AuditAction.MANUAL_CORRECTION_RAISED,
        entityType: 'ManualCorrectionTask',
        entityId: task.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: { paymentId: payment.id, savingsIds: params.savingsIds, kind: task.kind },
      },
      tx,
    )
    await recordAuditEvent(
      {
        actorId: params.actorId,
        affectedUserId: payment.memberId,
        action: AuditAction.PAYMENT_REVERSAL_REFUSED,
        entityType: 'Payment',
        entityId: payment.id,
        outcome: AuditOutcome.DENIED,
        metadata: { code: 'SAVINGS_FIRST_DEPOSIT_REVERSAL', manualCorrectionTaskId: task.id },
      },
      tx,
    )
  })
}

// ---------------------------------------------------------------------------
// Staff work lists
// ---------------------------------------------------------------------------

export async function listOpenReversalWork(db: Db = prisma) {
  const [alerts, tasks] = await Promise.all([
    db.capacityBreachAlert.findMany({
      where: { status: StaffTaskStatus.OPEN },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { member: { select: { id: true, name: true, username: true } } },
    }),
    db.manualCorrectionTask.findMany({
      where: { status: StaffTaskStatus.OPEN },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        member: { select: { id: true, name: true, username: true } },
        payment: { select: { paymentNumber: true, totalConfirmedAmount: true } },
        requestedBy: { select: { name: true } },
      },
    }),
  ])
  return { alerts, tasks }
}

export async function resolveCapacityBreachAlert(
  params: { alertId: string; actorId: string; note: string },
  db: Db = prisma,
) {
  const note = requireReason(params.note)
  return db.$transaction(async (tx) => {
    const alert = await tx.capacityBreachAlert.findUnique({ where: { id: params.alertId } })
    if (!alert) throw new AppError('NOT_FOUND', 'Alert not found.', { statusCode: 404 })
    await transition(tx.capacityBreachAlert, alert.id, StaffTaskStatus.OPEN, {
      status: StaffTaskStatus.RESOLVED,
      resolvedAt: new Date(),
      resolvedById: params.actorId,
      resolutionNote: note,
    }, 'This alert was already resolved.')
    await recordAuditEvent(
      {
        actorId: params.actorId,
        affectedUserId: alert.memberId,
        action: AuditAction.CAPACITY_BREACH_RESOLVED,
        entityType: 'CapacityBreachAlert',
        entityId: alert.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: { note },
      },
      tx,
    )
  })
}

/** OWNER only (checked by the action): marks a manual correction as done. */
export async function resolveManualCorrectionTask(
  params: { taskId: string; actorId: string; note: string },
  db: Db = prisma,
) {
  const note = requireReason(params.note)
  return db.$transaction(async (tx) => {
    const task = await tx.manualCorrectionTask.findUnique({ where: { id: params.taskId } })
    if (!task) throw new AppError('NOT_FOUND', 'Task not found.', { statusCode: 404 })
    await transition(tx.manualCorrectionTask, task.id, StaffTaskStatus.OPEN, {
      status: StaffTaskStatus.RESOLVED,
      resolvedAt: new Date(),
      resolvedById: params.actorId,
      resolutionNote: note,
    }, 'This task was already resolved.')
    await recordAuditEvent(
      {
        actorId: params.actorId,
        affectedUserId: task.memberId,
        action: AuditAction.MANUAL_CORRECTION_RESOLVED,
        entityType: 'ManualCorrectionTask',
        entityId: task.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: { note, paymentId: task.paymentId },
      },
      tx,
    )
  })
}
