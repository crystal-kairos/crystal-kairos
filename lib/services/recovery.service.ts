/**
 * Recovery cases, final notice and admin-approved execution (P3-06B, §2.4, D-06, A-10, A-19, C7).
 *
 * Lifecycle: ELIGIBLE → NOTICE_ISSUED → READY_FOR_EXECUTION → EXECUTED (partial) → CLOSED_*;
 * any open state ↔ ON_HOLD. The scheduler only opens and advances cases; money moves only in
 * `executeRecovery`, approved by a staff user with RECOVERY_EXECUTE after step-up (the action
 * layer enforces the session guard and step-up; this service enforces state, permissions passed
 * in the StaffActor, dual control and idempotency).
 *
 * Waterfall (§2.4 step 5): wallet → the debtor's own savings principal → the guarantor's savings up
 * to this obligation's reservation, the last stage only with a separate confirmation. Each step is
 * its own RECOVERY payment with allocations and one journal entry, so a later reversal (P3-09) can
 * undo a step on its own.
 */
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationStatus,
  AllocationTargetType,
  LedgerAccountType,
  NotificationEventType,
  PaymentComponentType,
  PaymentSource,
  PaymentStatus,
  RecoveryActionType,
  RecoveryCaseStatus,
  RecoveryFundingSource,
  RecoveryObligationType,
  SavingsStatus,
  SavingsWithdrawalKind,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { lockSequence } from '@/lib/db/sequence'
import { addDays, formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { formatNaira, roundMoney, toDecimal, type DecimalValue } from '@/lib/domain/money'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { evaluateOwnSavingsLien } from '@/lib/domain/capacity'
import { evaluateRecoveryEligibility, RECOVERY_ELIGIBLE_DAY_OFFSET } from '@/lib/domain/lateness'
import {
  RECOVERY_EXECUTABLE_STATUSES,
  RECOVERY_OPEN_STATUSES,
  computeNoticeDeadline,
  hasHoldExpired,
  hasNoticeDeadlinePassed,
  planLotDeductions,
  planRecoveryWaterfall,
  recoverableLotTotal,
  recoveryCaseIdempotencyKey,
  recoveryExecutionKey,
  type ComponentAmounts,
  type RecoverableLot,
  type RecoveryStepPlan,
  type RecoveryWaterfallPlan,
} from '@/lib/domain/recovery'
import { enforceDualControl, type StaffActor } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { postJournalEntry, postPenaltyWaiver, type JournalLineInput } from '@/lib/services/ledger.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { findSettlementCaseForMember } from '@/lib/services/settlement-freeze'
import { applyLoanAllocation } from '@/lib/services/loans.service'
import { afterEAjoAllocationsChanged, getEAjoContributionCreditAccounts } from '@/lib/services/eajo.service'
import {
  getGuarantorActiveReservations,
  getMemberEligibleSavingsPrincipal,
} from '@/lib/services/guarantees.service'
import { getAccruedInterest, LotForfeitReason, reverseLotAccruals } from '@/lib/services/savings.service'
import { recalculateLatenessInTx } from '@/lib/services/lateness.service'
import {
  RECOVERABLE_LOAN_STATUSES,
  closeSettledRecoveryCases,
  loadRecoveryObligation,
  type RecoveryObligation,
} from '@/lib/services/recovery-obligation.service'

type Tx = Prisma.TransactionClient
type Db = typeof prisma

const ZERO = new Prisma.Decimal(0)
const TX_OPTIONS = { maxWait: 10000, timeout: 30000 }

/** A notification produced by a workflow; sent only after the transaction commits. */
export interface RecoveryNotice {
  recipientId: string
  subject: string
  message: string
  /** P4-02: catalogue event, in-app link (member sub-path or admin path) and idempotency key. */
  event?: 'RECOVERY_CASE_OPENED' | 'RECOVERY_FINAL_NOTICE' | 'RECOVERY_EXECUTED' | 'PENALTY_WAIVED'
  link?: { member?: string; staff?: string }
  dedupeKey?: string
}

/** In-app link for the debtor of a case (P4-02). */
function borrowerLink(c: { loanId: string | null }): { member: string } {
  return { member: c.loanId ? `loans/${c.loanId}` : 'eajo' }
}

function asDb(tx: Tx): Db {
  return tx as unknown as Db
}

function err(code: string, message: string, statusCode = 409): AppError {
  return new AppError(code, message, { statusCode })
}

function requireStaffPermission(staff: StaffActor, permission: AdminPermission) {
  if (!hasPermissionInSet(staff.role, staff.permissions, permission)) {
    throw new AppError('FORBIDDEN', 'You do not have permission to perform this action.', { statusCode: 403 })
  }
}

function describeObligation(o: Pick<RecoveryObligation, 'obligationType' | 'sequenceNumber'>): string {
  return o.obligationType === RecoveryObligationType.LOAN_INSTALMENT
    ? `loan instalment ${o.sequenceNumber}`
    : `e-ajo contribution ${o.sequenceNumber}`
}

async function loadCase(tx: Tx, caseId: string) {
  const c = await tx.recoveryCase.findUnique({ where: { id: caseId } })
  if (!c) throw new AppError('NOT_FOUND', 'Recovery case not found.', { statusCode: 404 })
  return c
}

async function loadObligationOrThrow(tx: Tx, c: { obligationType: RecoveryObligationType; obligationId: string }) {
  const o = await loadRecoveryObligation(tx, c.obligationType, c.obligationId)
  if (!o) throw new AppError('NOT_FOUND', 'The obligation behind this case no longer exists.', { statusCode: 404 })
  return o
}

/** Locks the case's members (borrower and guarantor) and re-reads the case. */
async function lockCase(tx: Tx, caseId: string) {
  const first = await loadCase(tx, caseId)
  await lockMembers(tx, [first.borrowerId, ...(first.guarantorId ? [first.guarantorId] : [])])
  return loadCase(tx, caseId)
}

async function addAction(
  tx: Tx,
  data: {
    caseId: string
    type: RecoveryActionType
    actorId?: string | null
    fromStatus?: RecoveryCaseStatus | null
    toStatus?: RecoveryCaseStatus | null
    attemptNumber?: number | null
    idempotencyKey?: string | null
    reason?: string | null
    amount?: DecimalValue | null
    details?: Record<string, unknown> | null
    isSingleOperator?: boolean
  },
) {
  return tx.recoveryAction.create({
    data: {
      caseId: data.caseId,
      type: data.type,
      actorId: data.actorId ?? null,
      fromStatus: data.fromStatus ?? null,
      toStatus: data.toStatus ?? null,
      attemptNumber: data.attemptNumber ?? null,
      idempotencyKey: data.idempotencyKey ?? null,
      reason: data.reason ?? null,
      amount: data.amount === undefined || data.amount === null ? null : roundMoney(data.amount),
      details: (data.details ?? undefined) as Prisma.InputJsonValue | undefined,
      isSingleOperator: data.isSingleOperator ?? false,
    },
  })
}

// ---------------------------------------------------------------------------
// Opening cases (scheduler, idempotent, moves no money)
// ---------------------------------------------------------------------------

export interface OpenCaseResult {
  caseId: string | null
  created: boolean
  reopened: boolean
  reason?: string
}

/**
 * Opens one `RecoveryCase` for an obligation on day +15 (§2.4 step 1) when it still has an
 * outstanding balance, no receipt for it is in review and no case is already open. Reruns create
 * nothing. A case closed as paid is reopened when the obligation became overdue again (e.g. after
 * a payment reversal). The caller holds no lock; this takes the borrower's.
 */
export async function openCaseIfEligible(
  tx: Tx,
  params: { obligationType: RecoveryObligationType; obligationId: string; asOf?: string; actorId?: string | null },
): Promise<OpenCaseResult> {
  const asOf = params.asOf ?? lagosToday()
  const preview = await loadRecoveryObligation(tx, params.obligationType, params.obligationId)
  if (!preview) return { caseId: null, created: false, reopened: false, reason: 'NOT_FOUND' }
  await lockMembers(tx, [preview.borrowerId])
  const obligation = await loadObligationOrThrow(tx, params)
  if (!obligation.productOpen) return { caseId: null, created: false, reopened: false, reason: 'PRODUCT_CLOSED' }

  const eligibility = evaluateRecoveryEligibility({
    dueDate: obligation.dueDate,
    outstandingAmount: obligation.outstanding,
    asOf,
    shieldPaidOnDates: obligation.inReviewPaidOn,
  })
  // Any receipt in review blocks opening, whatever its paid-on date (§2.4 step 1).
  if (!eligibility.isEligible || obligation.inReview) {
    return { caseId: null, created: false, reopened: false, reason: 'NOT_ELIGIBLE' }
  }

  const key = recoveryCaseIdempotencyKey(params.obligationType, params.obligationId)
  const existing = await tx.recoveryCase.findUnique({ where: { idempotencyKey: key } })
  if (existing) {
    if (existing.status !== RecoveryCaseStatus.CLOSED_PAID) {
      return { caseId: existing.id, created: false, reopened: false, reason: 'CASE_EXISTS' }
    }
    await transition(tx.recoveryCase, existing.id, RecoveryCaseStatus.CLOSED_PAID, {
      status: RecoveryCaseStatus.ELIGIBLE,
      closedAt: null,
      closedById: null,
      closureReason: null,
      noticeIssuedAt: null,
      noticeIssuedById: null,
      noticeDeadline: null,
      guarantorId: obligation.reservation?.guarantorId ?? null,
      guaranteeReservationId: obligation.reservation?.id ?? null,
    })
    await addAction(tx, {
      caseId: existing.id,
      type: RecoveryActionType.REOPENED,
      actorId: params.actorId,
      fromStatus: RecoveryCaseStatus.CLOSED_PAID,
      toStatus: RecoveryCaseStatus.ELIGIBLE,
      amount: obligation.outstanding,
      details: { asOf },
    })
    await recordAuditEvent(
      {
        actorId: params.actorId ?? null,
        affectedUserId: obligation.borrowerId,
        action: AuditAction.RECOVERY_CASE_STATE_CHANGED,
        entityType: 'RecoveryCase',
        entityId: existing.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: RecoveryCaseStatus.CLOSED_PAID },
        afterState: { status: RecoveryCaseStatus.ELIGIBLE },
        metadata: { reopened: true, asOf },
      },
      tx,
    )
    return { caseId: existing.id, created: false, reopened: true }
  }

  const created = await tx.recoveryCase.create({
    data: {
      obligationType: params.obligationType,
      obligationId: params.obligationId,
      loanId: obligation.loanId,
      eajoMemberId: obligation.eajoMemberId,
      borrowerId: obligation.borrowerId,
      guarantorId: obligation.reservation?.guarantorId ?? null,
      guaranteeReservationId: obligation.reservation?.id ?? null,
      dueDate: obligation.dueDate,
      idempotencyKey: key,
      status: RecoveryCaseStatus.ELIGIBLE,
    },
  })
  await addAction(tx, {
    caseId: created.id,
    type: RecoveryActionType.OPENED,
    actorId: params.actorId,
    toStatus: RecoveryCaseStatus.ELIGIBLE,
    amount: obligation.outstanding,
    details: { asOf, daysPastDue: eligibility.daysPastDue },
  })
  await recordAuditEvent(
    {
      actorId: params.actorId ?? null,
      affectedUserId: obligation.borrowerId,
      action: AuditAction.RECOVERY_CASE_OPENED,
      entityType: 'RecoveryCase',
      entityId: created.id,
      outcome: AuditOutcome.SUCCESS,
      afterState: { status: RecoveryCaseStatus.ELIGIBLE },
      metadata: {
        obligationType: params.obligationType,
        obligationId: params.obligationId,
        outstanding: obligation.outstanding.toFixed(2),
        asOf,
      },
    },
    tx,
  )
  return { caseId: created.id, created: true, reopened: false }
}

/** Obligations that may need a case on `asOf` (due on or before asOf − 15, not settled). */
export async function findRecoveryCandidates(
  db: Tx | Db,
  asOf: string,
): Promise<Array<{ obligationType: RecoveryObligationType; obligationId: string }>> {
  const cutoff = addDays(asOf, -RECOVERY_ELIGIBLE_DAY_OFFSET)
  const open = await db.recoveryCase.findMany({
    where: { status: { in: [...RECOVERY_OPEN_STATUSES] } },
    select: { obligationId: true },
  })
  const openIds = new Set(open.map((o) => o.obligationId))
  const instalments = await db.loanInstalment.findMany({
    where: {
      dueDate: { lte: cutoff },
      status: { notIn: ['COMPLETED', 'WAIVED'] },
      loan: { status: { in: [...RECOVERABLE_LOAN_STATUSES] } },
    },
    select: { id: true },
    orderBy: { dueDate: 'asc' },
  })
  const periods = await db.eAjoContributionPeriod.findMany({
    where: {
      dueDate: { lte: cutoff },
      status: { notIn: ['COMPLETED', 'WAIVED'] },
      eajoMember: { status: 'ACTIVE' },
    },
    select: { id: true },
    orderBy: { dueDate: 'asc' },
  })
  return [
    ...instalments
      .filter((i) => !openIds.has(i.id))
      .map((i) => ({ obligationType: RecoveryObligationType.LOAN_INSTALMENT, obligationId: i.id })),
    ...periods
      .filter((p) => !openIds.has(p.id))
      .map((p) => ({ obligationType: RecoveryObligationType.EAJO_PERIOD, obligationId: p.id })),
  ]
}

// ---------------------------------------------------------------------------
// Advancing cases (scheduler): close paid, release expired holds, notice → ready
// ---------------------------------------------------------------------------

export type AdvanceOutcome = 'CLOSED_PAID' | 'HOLD_RELEASED' | 'READY' | 'UNCHANGED'

/** Advances one open case (§2.4 step 3). Idempotent; never moves money. */
export async function advanceCase(
  tx: Tx,
  params: { caseId: string; asOf?: string; actorId?: string | null },
): Promise<AdvanceOutcome> {
  const asOf = params.asOf ?? lagosToday()
  let c = await lockCase(tx, params.caseId)
  if (!RECOVERY_OPEN_STATUSES.includes(c.status)) return 'UNCHANGED'
  const obligation = await loadObligationOrThrow(tx, c)

  if (obligation.outstanding.lte(0)) {
    const closed = await closeSettledRecoveryCases(tx, {
      loanId: c.loanId,
      eajoMemberId: c.eajoMemberId,
      actorId: params.actorId,
    })
    return closed > 0 ? 'CLOSED_PAID' : 'UNCHANGED'
  }

  let outcome: AdvanceOutcome = 'UNCHANGED'
  if (c.status === RecoveryCaseStatus.ON_HOLD && hasHoldExpired(c.holdUntil, asOf)) {
    await releaseHoldInTx(tx, c, { actorId: params.actorId ?? null, reason: 'Hold period ended.' })
    c = await loadCase(tx, c.id)
    outcome = 'HOLD_RELEASED'
  }

  if (
    c.status === RecoveryCaseStatus.NOTICE_ISSUED &&
    c.noticeDeadline &&
    hasNoticeDeadlinePassed(c.noticeDeadline, asOf) &&
    !obligation.inReview &&
    obligation.productOpen
  ) {
    await transition(tx.recoveryCase, c.id, RecoveryCaseStatus.NOTICE_ISSUED, {
      status: RecoveryCaseStatus.READY_FOR_EXECUTION,
    })
    await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.MARKED_READY,
      actorId: params.actorId,
      fromStatus: RecoveryCaseStatus.NOTICE_ISSUED,
      toStatus: RecoveryCaseStatus.READY_FOR_EXECUTION,
      amount: obligation.outstanding,
      details: { asOf, noticeDeadline: formatDateOnly(c.noticeDeadline) },
    })
    await recordAuditEvent(
      {
        actorId: params.actorId ?? null,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_CASE_STATE_CHANGED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: RecoveryCaseStatus.NOTICE_ISSUED },
        afterState: { status: RecoveryCaseStatus.READY_FOR_EXECUTION },
        metadata: { asOf },
      },
      tx,
    )
    outcome = 'READY'
  }
  return outcome
}

// ---------------------------------------------------------------------------
// Waterfall availability and preview
// ---------------------------------------------------------------------------

async function loadRecoverableLots(tx: Tx, memberId: string): Promise<RecoverableLot[]> {
  const lots = await tx.savingsLot.findMany({
    where: {
      voidedAt: null,
      savings: { userId: memberId, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED] } },
    },
    include: { savings: { select: { status: true } } },
  })
  if (lots.length === 0) return []
  const used = await tx.recoveryFunding.groupBy({
    by: ['savingsLotId'],
    where: { savingsLotId: { in: lots.map((l) => l.id) }, reversedAt: null },
    _sum: { amount: true },
  })
  const usedMap = new Map(used.map((u) => [u.savingsLotId, u._sum.amount ?? ZERO]))
  return lots.map((l) => ({
    lotId: l.id,
    savingsId: l.savingsId,
    planStatus: l.savings.status,
    valueDate: l.valueDate,
    createdAt: l.createdAt,
    remaining: roundMoney(Prisma.Decimal.max(ZERO, l.principal.minus(usedMap.get(l.id) ?? ZERO))),
  }))
}

export interface RecoveryAvailability {
  walletAvailable: Prisma.Decimal
  ownSavingsAvailable: Prisma.Decimal
  ownSavingsNote: string | null
  guarantorId: string | null
  guarantorName: string | null
  reservationId: string | null
  reservedAmount: Prisma.Decimal
  guarantorAvailable: Prisma.Decimal
  guarantorNote: string | null
}

/**
 * Money each waterfall stage may use (§2.4 step 5): the debtor's available wallet credit; the
 * debtor's savings principal not reserved for someone else's guarantee; the guarantor's savings
 * up to this obligation's reservation and never touching their other reservations.
 */
async function computeAvailability(tx: Tx, obligation: RecoveryObligation): Promise<RecoveryAvailability> {
  const wallet = await getWalletSummary(obligation.borrowerId, tx)
  const walletAvailable = roundMoney(Prisma.Decimal.max(ZERO, wallet.availableBalance))

  let ownSavingsAvailable = ZERO
  let ownSavingsNote: string | null = null
  const ownLots = await loadRecoverableLots(tx, obligation.borrowerId)
  const ownEligible = await getMemberEligibleSavingsPrincipal(obligation.borrowerId, tx)
  const ownReservedForOthers = await getGuarantorActiveReservations(obligation.borrowerId, tx)
  ownSavingsAvailable = roundMoney(
    Prisma.Decimal.min(recoverableLotTotal(ownLots), Prisma.Decimal.max(ZERO, ownEligible.minus(ownReservedForOthers))),
  )
  if (ownReservedForOthers.gt(0)) {
    ownSavingsNote = `${formatNaira(ownReservedForOthers)} of the member's savings secures other members' guarantees and is not used.`
  }
  if (obligation.obligationType === RecoveryObligationType.EAJO_PERIOD) {
    const loans = await tx.loan.findMany({
      where: { userId: obligation.borrowerId },
      select: { status: true },
    })
    // ASSUMPTION OQ-21: savings locked for the member's own loan are not used for e-ajo debts.
    if (evaluateOwnSavingsLien(loans).isLocked) {
      ownSavingsAvailable = ZERO
      ownSavingsNote = "The member's savings are locked for their own loan and are not used for e-ajo arrears."
    }
  }

  let guarantorAvailable = ZERO
  let guarantorNote = obligation.guarantorStageNote
  let guarantorName: string | null = null
  const reservation = obligation.reservation
  if (reservation) {
    const g = await tx.user.findUnique({ where: { id: reservation.guarantorId }, select: { name: true } })
    guarantorName = g?.name ?? null
  }
  if (reservation && obligation.guarantorStageAllowed) {
    const gLots = await loadRecoverableLots(tx, reservation.guarantorId)
    const gEligible = await getMemberEligibleSavingsPrincipal(reservation.guarantorId, tx)
    const gOtherReservations = await getGuarantorActiveReservations(reservation.guarantorId, tx, reservation.id)
    const gFree = Prisma.Decimal.min(
      recoverableLotTotal(gLots),
      Prisma.Decimal.max(ZERO, gEligible.minus(gOtherReservations)),
    )
    guarantorAvailable = roundMoney(Prisma.Decimal.min(reservation.reservedAmount, gFree))
    if (guarantorAvailable.lt(reservation.reservedAmount)) {
      guarantorNote = "The guarantor's savings no longer cover the whole reservation."
    }
  }

  return {
    walletAvailable,
    ownSavingsAvailable,
    ownSavingsNote,
    guarantorId: reservation?.guarantorId ?? null,
    guarantorName,
    reservationId: reservation?.id ?? null,
    reservedAmount: roundMoney(reservation?.reservedAmount ?? ZERO),
    guarantorAvailable,
    guarantorNote,
  }
}

/** Brings penalties up to the day before `today`, the way a wallet payment on `today` would. */
async function syncLateness(tx: Tx, obligation: RecoveryObligation, today: string, actorId: string | null) {
  const target = obligation.loanId
    ? { obligationType: 'LOAN' as const, obligationId: obligation.loanId }
    : { obligationType: 'EAJO' as const, obligationId: obligation.eajoMemberId as string }
  await recalculateLatenessInTx(tx, {
    ...target,
    asOf: formatDateOnly(addDays(today, -1)),
    actorId,
    reverseAccrualsAfterAsOf: true,
  })
}

export interface RecoveryPreview {
  caseId: string
  status: RecoveryCaseStatus
  asOf: string
  nextAttemptNumber: number
  obligation: {
    type: RecoveryObligationType
    description: string
    dueDate: string
    due: ComponentAmounts
    outstanding: Prisma.Decimal
    inReview: boolean
  }
  availability: RecoveryAvailability
  /** The waterfall without the guarantor stage. */
  withoutGuarantor: RecoveryWaterfallPlan
  /** The waterfall if the approver confirms the guarantor stage. */
  withGuarantor: RecoveryWaterfallPlan
}

async function buildPreview(
  tx: Tx,
  caseId: string,
  today: string,
  actorId: string | null,
  options: { syncLateness: boolean } = { syncLateness: true },
): Promise<RecoveryPreview> {
  const c = await lockCase(tx, caseId)
  let obligation = await loadObligationOrThrow(tx, c)
  if (options.syncLateness && RECOVERY_OPEN_STATUSES.includes(c.status) && obligation.productOpen) {
    await syncLateness(tx, obligation, today, actorId)
    obligation = await loadObligationOrThrow(tx, c)
  }
  const availability = await computeAvailability(tx, obligation)
  const base = {
    due: obligation.due,
    walletAvailable: availability.walletAvailable,
    ownSavingsAvailable: availability.ownSavingsAvailable,
    guarantorAvailable: availability.guarantorAvailable,
  }
  return {
    caseId: c.id,
    status: c.status,
    asOf: today,
    nextAttemptNumber: c.executionAttempts + 1,
    obligation: {
      type: obligation.obligationType,
      description: describeObligation(obligation),
      dueDate: formatDateOnly(obligation.dueDate),
      due: obligation.due,
      outstanding: obligation.outstanding,
      inReview: obligation.inReview,
    },
    availability,
    withoutGuarantor: planRecoveryWaterfall({ ...base, includeGuarantorStage: false }),
    withGuarantor: planRecoveryWaterfall({ ...base, includeGuarantorStage: true }),
  }
}

class PreviewRollback extends Error {
  constructor(readonly preview: RecoveryPreview) {
    super('preview rollback')
  }
}

/**
 * Computes the exact waterfall an execution today would apply, without writing anything: the
 * same lateness catch-up the execution runs is done inside a transaction that is then rolled back.
 */
export async function previewExecution(
  params: { caseId: string; today?: string },
  db: Db = prisma,
): Promise<RecoveryPreview> {
  const today = params.today ?? lagosToday()
  try {
    await db.$transaction(async (tx) => {
      throw new PreviewRollback(await buildPreview(tx, params.caseId, today, null))
    }, TX_OPTIONS)
  } catch (e) {
    if (e instanceof PreviewRollback) return e.preview
    throw e
  }
  throw new Error('unreachable')
}

// ---------------------------------------------------------------------------
// Final notice
// ---------------------------------------------------------------------------

/**
 * Issues the final notice (§2.4 step 2): ELIGIBLE → NOTICE_ISSUED with deadline
 * `today + finalNoticeDays`. Refused while a receipt for the obligation is in review.
 * Returns the notices to send to the debtor and, when the guarantor stage may apply, the guarantor.
 */
export async function issueFinalNotice(
  params: { caseId: string; staff: StaffActor; today?: string },
  db: Db = prisma,
): Promise<{ caseId: string; noticeDeadline: string; amountDue: Prisma.Decimal; notices: RecoveryNotice[] }> {
  requireStaffPermission(params.staff, AdminPermission.RECOVERY_MANAGE)
  const today = params.today ?? lagosToday()
  const finalNoticeDays = await getSocietySetting('finalNoticeDays')

  return db.$transaction(async (tx) => {
    // Same caught-up balances as the preview and an execution today (penalties up to yesterday).
    const preview = await buildPreview(tx, params.caseId, today, params.staff.id)
    const c = await loadCase(tx, params.caseId)
    if (c.status !== RecoveryCaseStatus.ELIGIBLE) {
      throw err('INVALID_STATE', 'A final notice can only be issued for a case that is eligible.')
    }
    if (preview.obligation.inReview) {
      throw err('OBLIGATION_IN_REVIEW', 'A receipt for this obligation is waiting for review. Review it first.')
    }
    if (preview.obligation.outstanding.lte(0)) {
      throw err('NOTHING_DUE', 'Nothing is due on this obligation any more.')
    }
    const deadline = computeNoticeDeadline(today, finalNoticeDays)
    const due = preview.obligation.due
    await transition(tx.recoveryCase, c.id, RecoveryCaseStatus.ELIGIBLE, {
      status: RecoveryCaseStatus.NOTICE_ISSUED,
      noticeIssuedAt: new Date(),
      noticeIssuedById: params.staff.id,
      noticeDeadline: parseDateOnly(deadline),
      amountDueSnapshot: preview.obligation.outstanding,
      penaltyDueSnapshot: due.penalty,
      interestDueSnapshot: due.interest,
      principalDueSnapshot: due.principal,
      guarantorId: preview.availability.guarantorId,
      guaranteeReservationId: preview.availability.reservationId,
    })

    const plan = preview.withGuarantor
    const guarantorMayApply = plan.guarantor.gt(0)
    await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.NOTICE_ISSUED,
      actorId: params.staff.id,
      fromStatus: RecoveryCaseStatus.ELIGIBLE,
      toStatus: RecoveryCaseStatus.NOTICE_ISSUED,
      amount: preview.obligation.outstanding,
      details: {
        noticeDeadline: deadline,
        finalNoticeDays,
        penalty: due.penalty.toFixed(2),
        interest: due.interest.toFixed(2),
        principal: due.principal.toFixed(2),
        fromWallet: plan.wallet.toFixed(2),
        fromOwnSavings: plan.ownSavings.toFixed(2),
        fromGuarantor: plan.guarantor.toFixed(2),
        guarantorNotified: guarantorMayApply,
      },
    })
    await recordAuditEvent(
      {
        actorId: params.staff.id,
        actorRole: params.staff.role,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_NOTICE_ISSUED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: RecoveryCaseStatus.ELIGIBLE },
        afterState: { status: RecoveryCaseStatus.NOTICE_ISSUED },
        metadata: { noticeDeadline: deadline, amountDue: preview.obligation.outstanding.toFixed(2) },
      },
      tx,
    )

    const what = preview.obligation.description
    const breakdown =
      `Amount due: ${formatNaira(preview.obligation.outstanding)} (penalties ${formatNaira(due.penalty)}, ` +
      `interest ${formatNaira(due.interest)}, principal or contribution ${formatNaira(due.principal)}).`
    const sources: string[] = []
    if (plan.wallet.gt(0)) sources.push(`${formatNaira(plan.wallet)} from your wallet`)
    if (plan.ownSavings.gt(0)) sources.push(`${formatNaira(plan.ownSavings)} from your savings`)
    if (plan.guarantor.gt(0)) sources.push(`up to ${formatNaira(plan.guarantor)} from your guarantor's savings`)
    const notices: RecoveryNotice[] = [
      {
        recipientId: c.borrowerId,
        event: 'RECOVERY_FINAL_NOTICE',
        link: borrowerLink(c),
        dedupeKey: `recovery-final-notice:${c.id}:${deadline}`,
        subject: 'Final notice: overdue payment',
        message:
          `Your ${what} (due ${preview.obligation.dueDate}) is overdue. ${breakdown} ` +
          `Please pay by ${deadline}. If it is still unpaid after that date, the cooperative may recover it` +
          (sources.length ? `: ${sources.join(', then ')}.` : ' from your wallet and savings.') +
          ' Recovery is always approved by a staff member first.',
      },
    ]
    if (guarantorMayApply && preview.availability.guarantorId) {
      notices.push({
        recipientId: preview.availability.guarantorId,
        event: 'RECOVERY_FINAL_NOTICE',
        link: { member: 'guarantees' },
        dedupeKey: `recovery-final-notice:${c.id}:${deadline}`,
        subject: 'Final notice to a member you guarantee',
        message:
          `A member you guarantee has an overdue ${what} of ${formatNaira(preview.obligation.outstanding)}. ` +
          `If it is not paid by ${deadline}, up to ${formatNaira(plan.guarantor)} of your reserved savings may be ` +
          'used to recover it, after a separate staff approval.',
      })
    }
    return { caseId: c.id, noticeDeadline: deadline, amountDue: preview.obligation.outstanding, notices }
  }, TX_OPTIONS)
}

// ---------------------------------------------------------------------------
// Hold
// ---------------------------------------------------------------------------

async function releaseHoldInTx(
  tx: Tx,
  c: { id: string; borrowerId: string; status: RecoveryCaseStatus; statusBeforeHold: RecoveryCaseStatus | null },
  params: { actorId: string | null; reason: string },
) {
  const back = c.statusBeforeHold ?? RecoveryCaseStatus.ELIGIBLE
  await transition(tx.recoveryCase, c.id, RecoveryCaseStatus.ON_HOLD, {
    status: back,
    statusBeforeHold: null,
    holdReason: null,
    holdUntil: null,
  })
  await addAction(tx, {
    caseId: c.id,
    type: RecoveryActionType.HOLD_RELEASED,
    actorId: params.actorId,
    fromStatus: RecoveryCaseStatus.ON_HOLD,
    toStatus: back,
    reason: params.reason,
  })
  await recordAuditEvent(
    {
      actorId: params.actorId,
      affectedUserId: c.borrowerId,
      action: AuditAction.RECOVERY_HOLD_RELEASED,
      entityType: 'RecoveryCase',
      entityId: c.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: RecoveryCaseStatus.ON_HOLD },
      afterState: { status: back },
      metadata: { reason: params.reason },
    },
    tx,
  )
  return back
}

/** Puts an open case on hold (reason required, optional until-date). */
export async function holdCase(
  params: { caseId: string; staff: StaffActor; reason: string; holdUntil?: string | null; today?: string },
  db: Db = prisma,
) {
  requireStaffPermission(params.staff, AdminPermission.RECOVERY_MANAGE)
  const reason = params.reason?.trim()
  if (!reason) throw new AppError('REASON_REQUIRED', 'Give a reason for the hold.', { statusCode: 422 })
  const today = params.today ?? lagosToday()
  const holdUntil = params.holdUntil ? formatDateOnly(parseDateOnly(params.holdUntil)) : null
  if (holdUntil && holdUntil < today) {
    throw new AppError('INVALID_DATE', 'The hold end date cannot be in the past.', { statusCode: 422 })
  }
  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, params.caseId)
    if (!RECOVERY_OPEN_STATUSES.includes(c.status) || c.status === RecoveryCaseStatus.ON_HOLD) {
      throw err('INVALID_STATE', 'Only an open case that is not already on hold can be put on hold.')
    }
    await transition(tx.recoveryCase, c.id, c.status, {
      status: RecoveryCaseStatus.ON_HOLD,
      statusBeforeHold: c.status,
      holdReason: reason,
      holdUntil: holdUntil ? parseDateOnly(holdUntil) : null,
    })
    await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.HELD,
      actorId: params.staff.id,
      fromStatus: c.status,
      toStatus: RecoveryCaseStatus.ON_HOLD,
      reason,
      details: { holdUntil },
    })
    await recordAuditEvent(
      {
        actorId: params.staff.id,
        actorRole: params.staff.role,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_CASE_HELD,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: c.status },
        afterState: { status: RecoveryCaseStatus.ON_HOLD },
        metadata: { reason, holdUntil },
      },
      tx,
    )
    return { caseId: c.id, status: RecoveryCaseStatus.ON_HOLD }
  }, TX_OPTIONS)
}

/** Releases a hold: the case returns to the state it had before. */
export async function releaseHold(params: { caseId: string; staff: StaffActor; reason?: string }, db: Db = prisma) {
  requireStaffPermission(params.staff, AdminPermission.RECOVERY_MANAGE)
  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, params.caseId)
    if (c.status !== RecoveryCaseStatus.ON_HOLD) throw err('INVALID_STATE', 'This case is not on hold.')
    const status = await releaseHoldInTx(tx, c, {
      actorId: params.staff.id,
      reason: params.reason?.trim() || 'Hold released by staff.',
    })
    return { caseId: c.id, status }
  }, TX_OPTIONS)
}

// ---------------------------------------------------------------------------
// Penalty waiver
// ---------------------------------------------------------------------------

/**
 * Waives part or all of the obligation's outstanding penalties (PENALTY_WAIVE, reason required).
 * Posts a waiver (Dr WAIVER_EXPENSE / Cr penalty receivable); nothing is deleted. Waivers do not
 * reduce `penaltiesAssessedNet`, so the cap logic never re-accrues a waived amount (§2.2). When
 * nothing is left due the case closes as `CLOSED_WAIVED`.
 */
export async function waivePenalties(
  params: { caseId: string; staff: StaffActor; reason: string; amount?: DecimalValue | null; today?: string },
  db: Db = prisma,
) {
  requireStaffPermission(params.staff, AdminPermission.PENALTY_WAIVE)
  const reason = params.reason?.trim()
  if (!reason) throw new AppError('REASON_REQUIRED', 'Give a reason for the waiver.', { statusCode: 422 })
  const today = params.today ?? lagosToday()

  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, params.caseId)
    if (!RECOVERY_OPEN_STATUSES.includes(c.status)) throw err('INVALID_STATE', 'This case is closed.')
    // Waive against the same caught-up balances the case screen shows (penalties up to yesterday).
    const current = await loadObligationOrThrow(tx, c)
    if (current.productOpen) await syncLateness(tx, current, today, params.staff.id)
    const obligation = await loadObligationOrThrow(tx, c)
    const outstandingPenalty = obligation.due.penalty
    if (outstandingPenalty.lte(0)) throw err('NOTHING_TO_WAIVE', 'There are no outstanding penalties to waive.', 422)
    const amount =
      params.amount === undefined || params.amount === null || params.amount === ''
        ? outstandingPenalty
        : roundMoney(params.amount)
    if (amount.lte(0) || amount.gt(outstandingPenalty)) {
      throw new AppError(
        'INVALID_AMOUNT',
        `The waiver must be more than ₦0 and at most the outstanding penalties (${formatNaira(outstandingPenalty)}).`,
        { statusCode: 422 },
      )
    }

    if (c.obligationType === RecoveryObligationType.LOAN_INSTALMENT) {
      await tx.loanInstalment.update({
        where: { id: c.obligationId },
        data: { penaltyWaived: { increment: amount } },
      })
    } else {
      await tx.eAjoContributionPeriod.update({
        where: { id: c.obligationId },
        data: { penaltyWaived: { increment: amount } },
      })
    }
    const waiverNumber = (await tx.recoveryAction.count({
      where: { caseId: c.id, type: RecoveryActionType.PENALTIES_WAIVED },
    })) + 1
    const entry = await postPenaltyWaiver(tx, {
      amount,
      memberId: c.borrowerId,
      sourceType: c.loanId ? 'LOAN' : 'EAJO',
      sourceId: (c.loanId ?? c.eajoMemberId) as string,
      effectiveDate: parseDateOnly(today),
      idempotencyKey: `recovery-waiver:${c.id}:${waiverNumber}`,
      postedById: params.staff.id,
      description: `Penalty waiver on recovery case ${c.id} (${describeObligation(obligation)})`,
    })

    const after = await loadObligationOrThrow(tx, c)
    const closes = after.outstanding.lte(0)
    if (closes) {
      await transition(tx.recoveryCase, c.id, c.status, {
        status: RecoveryCaseStatus.CLOSED_WAIVED,
        statusBeforeHold: null,
        closedAt: new Date(),
        closedById: params.staff.id,
        closureReason: reason,
      })
    }
    await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.PENALTIES_WAIVED,
      actorId: params.staff.id,
      fromStatus: c.status,
      toStatus: closes ? RecoveryCaseStatus.CLOSED_WAIVED : c.status,
      reason,
      amount,
      details: { journalEntryId: entry.id, remainingDue: after.outstanding.toFixed(2) },
    })
    // P4-02: tell the member (outbox row commits with the waiver).
    await enqueueNotificationsSafely(tx, {
      event: NotificationEventType.PENALTY_WAIVED,
      recipientIds: [c.borrowerId],
      title: 'Penalty waived',
      message:
        `${formatNaira(amount)} of late-payment penalties on your ${describeObligation(obligation)} was waived. ` +
        (closes ? 'Nothing more is due on it.' : `${formatNaira(after.outstanding)} is still due.`),
      link: borrowerLink(c),
      dedupeKey: `penalty-waived:${c.id}:${waiverNumber}`,
      triggeredBy: params.staff.id,
    })
    if (closes) {
      await addAction(tx, {
        caseId: c.id,
        type: RecoveryActionType.CLOSED_WAIVED,
        actorId: params.staff.id,
        fromStatus: c.status,
        toStatus: RecoveryCaseStatus.CLOSED_WAIVED,
        reason,
      })
    }
    await recordAuditEvent(
      {
        actorId: params.staff.id,
        actorRole: params.staff.role,
        affectedUserId: c.borrowerId,
        action: AuditAction.PENALTY_WAIVED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: c.status },
        afterState: { status: closes ? RecoveryCaseStatus.CLOSED_WAIVED : c.status },
        metadata: {
          amount: amount.toFixed(2),
          reason,
          obligationType: c.obligationType,
          obligationId: c.obligationId,
          journalEntryId: entry.id,
        },
      },
      tx,
    )
    // Statuses follow from the balances (e.g. instalment completed).
    await recalculateLatenessInTx(tx, {
      obligationType: c.loanId ? 'LOAN' : 'EAJO',
      obligationId: (c.loanId ?? c.eajoMemberId) as string,
      asOf: today,
      actorId: params.staff.id,
    })
    return { caseId: c.id, waived: amount, closed: closes, remainingDue: after.outstanding }
  }, TX_OPTIONS)
}

// ---------------------------------------------------------------------------
// Write-off (OWNER only, OQ-19 option a)
// ---------------------------------------------------------------------------

/**
 * Writes off what is still due on the case's obligation (§2.4, owner decision OQ-19 option a).
 * OWNER only (the action layer also requires step-up). The amounts are recorded on the instalment
 * (`principalWrittenOff`, `interestWrittenOff`) or contribution period (`contributionWrittenOff`)
 * and penalties are added to `penaltyWaived`, so they stop being outstanding everywhere; the
 * journal books them as bad debt (Dr BAD_DEBT_EXPENSE / Cr the receivables). Penalties stop from the
 * write-off date. Reservations are released only afterwards, by the normal refresh (lower exposure,
 * completion). E-ajo arrears can be written off only after the payout (before it the cooperative
 * has advanced nothing; cancel the participation instead).
 */
export async function writeOffCase(
  params: { caseId: string; staff: StaffActor; reason: string; today?: string },
  db: Db = prisma,
) {
  if (params.staff.role !== UserRole.OWNER) {
    throw new AppError('FORBIDDEN', 'Only the cooperative owner can write off a debt.', { statusCode: 403 })
  }
  const reason = params.reason?.trim()
  if (!reason) throw new AppError('REASON_REQUIRED', 'Give a reason for the write-off.', { statusCode: 422 })
  const today = params.today ?? lagosToday()

  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, params.caseId)
    if (!RECOVERY_OPEN_STATUSES.includes(c.status)) throw err('INVALID_STATE', 'This case is closed.')
    const current = await loadObligationOrThrow(tx, c)
    if (current.inReview) {
      throw err('OBLIGATION_IN_REVIEW', 'A receipt for this obligation is waiting for review. Review it first.')
    }
    if (c.obligationType === RecoveryObligationType.EAJO_PERIOD && !current.payoutPaid) {
      throw err(
        'WRITE_OFF_BEFORE_PAYOUT',
        'E-ajo arrears can only be written off after the participant has received the payout. Cancel the participation instead.',
      )
    }
    if (current.productOpen) await syncLateness(tx, current, today, params.staff.id)
    const obligation = await loadObligationOrThrow(tx, c)
    const due = obligation.due
    if (obligation.outstanding.lte(0)) throw err('NOTHING_DUE', 'Nothing is due on this obligation any more.', 422)

    const writtenOffOn = parseDateOnly(today)
    const isLoan = c.obligationType === RecoveryObligationType.LOAN_INSTALMENT
    const targetId = (isLoan ? c.loanId : c.eajoMemberId) as string
    if (isLoan) {
      await tx.loanInstalment.update({
        where: { id: c.obligationId },
        data: {
          principalWrittenOff: { increment: due.principal },
          interestWrittenOff: { increment: due.interest },
          penaltyWaived: { increment: due.penalty },
          writtenOffOn,
        },
      })
      await tx.loan.update({ where: { id: targetId }, data: { isDefaulted: true } })
    } else {
      await tx.eAjoContributionPeriod.update({
        where: { id: c.obligationId },
        data: {
          contributionWrittenOff: { increment: due.principal },
          penaltyWaived: { increment: due.penalty },
          writtenOffOn,
        },
      })
    }

    const eajoCredit = isLoan
      ? null
      : (await getEAjoContributionCreditAccounts(tx, [targetId])).get(targetId) ??
        LedgerAccountType.EAJO_ADVANCE_RECEIVABLE
    const credit = (accountType: LedgerAccountType, amount: Prisma.Decimal): JournalLineInput => ({
      accountType,
      debit: 0,
      credit: amount,
      memberId: c.borrowerId,
      accountRefType: isLoan ? 'LOAN' : 'EAJO',
      accountRefId: targetId,
    })
    const lines: JournalLineInput[] = [
      { accountType: LedgerAccountType.BAD_DEBT_EXPENSE, debit: obligation.outstanding, credit: 0 },
    ]
    if (due.penalty.gt(0)) {
      lines.push(
        credit(isLoan ? LedgerAccountType.LOAN_PENALTY_RECEIVABLE : LedgerAccountType.EAJO_PENALTY_RECEIVABLE, due.penalty),
      )
    }
    if (due.interest.gt(0)) lines.push(credit(LedgerAccountType.LOAN_INTEREST_RECEIVABLE, due.interest))
    if (due.principal.gt(0)) {
      lines.push(credit(isLoan ? LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL : (eajoCredit as LedgerAccountType), due.principal))
    }
    const entry = await postJournalEntry(tx, {
      sourceType: 'RECOVERY_WRITE_OFF',
      sourceId: c.id,
      idempotencyKey: `recovery-writeoff:${c.id}`,
      description: `Write-off of ${describeObligation(obligation)} (recovery case ${c.id})`,
      effectiveDate: writtenOffOn,
      postedById: params.staff.id,
      reason,
      lines,
    })

    await transition(tx.recoveryCase, c.id, c.status, {
      status: RecoveryCaseStatus.CLOSED_WRITTEN_OFF,
      statusBeforeHold: null,
      closedAt: new Date(),
      closedById: params.staff.id,
      closureReason: reason,
    })
    const details = {
      penalty: due.penalty.toFixed(2),
      interest: due.interest.toFixed(2),
      principal: due.principal.toFixed(2),
      journalEntryId: entry.id,
      writtenOffOn: today,
    }
    await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.WRITTEN_OFF,
      actorId: params.staff.id,
      fromStatus: c.status,
      toStatus: RecoveryCaseStatus.CLOSED_WRITTEN_OFF,
      reason,
      amount: obligation.outstanding,
      details,
    })
    await recordAuditEvent(
      {
        actorId: params.staff.id,
        actorRole: params.staff.role,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_CASE_CLOSED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: c.status },
        afterState: { status: RecoveryCaseStatus.CLOSED_WRITTEN_OFF },
        metadata: { writtenOff: obligation.outstanding.toFixed(2), reason, ...details },
      },
      tx,
    )

    // Statuses, exposure and reservations follow from the new balances (released only now).
    if (obligation.eajoMemberId) {
      await afterEAjoAllocationsChanged(tx, [obligation.eajoMemberId], { actorId: params.staff.id, today })
    }
    await recalculateLatenessInTx(tx, {
      obligationType: isLoan ? 'LOAN' : 'EAJO',
      obligationId: targetId,
      asOf: today,
      actorId: params.staff.id,
    })
    return {
      caseId: c.id,
      writtenOff: obligation.outstanding,
      components: due,
      journalEntryId: entry.id,
    }
  }, TX_OPTIONS)
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export interface ExecuteRecoveryInput {
  caseId: string
  staff: StaffActor
  /** Must be the case's next attempt number (shown on the preview). */
  attemptNumber: number
  /** The approver ticked the separate guarantor-stage confirmation. */
  confirmGuarantorStage: boolean
  /** Totals from the preview the approver saw; execution refuses if they changed. */
  expected?: { wallet: DecimalValue; ownSavings: DecimalValue; guarantor: DecimalValue } | null
  today?: string
}

export interface ExecuteRecoveryResult {
  caseId: string
  attemptNumber: number
  status: RecoveryCaseStatus
  wallet: Prisma.Decimal
  ownSavings: Prisma.Decimal
  guarantor: Prisma.Decimal
  total: Prisma.Decimal
  residual: Prisma.Decimal
  paymentIds: string[]
  journalEntryIds: string[]
  idempotentReplay: boolean
  singleOperator: boolean
  notices: RecoveryNotice[]
}

async function nextPaymentNumber(tx: Tx) {
  await lockSequence(tx, 'PAY')
  const last = await tx.payment.findFirst({ orderBy: { paymentNumber: 'desc' }, select: { paymentNumber: true } })
  return formatSequentialNumber('PAY', nextSequenceAfter(last?.paymentNumber ?? null))
}

const COMPONENT_TYPES: Array<[keyof ComponentAmounts, PaymentComponentType]> = [
  ['penalty', PaymentComponentType.PENALTY],
  ['interest', PaymentComponentType.INTEREST],
  ['principal', PaymentComponentType.PRINCIPAL],
]

/**
 * Deducts `amount` of a member's savings principal lot by lot and returns the journal debit lines.
 * Lots of plans before maturity lose their accrued interest, as on an early withdrawal (§2.5).
 */
async function deductSavings(
  tx: Tx,
  params: {
    memberId: string
    amount: Prisma.Decimal
    caseId: string
    actionId: string
    source: RecoveryFundingSource
    reservationId: string | null
    actorId: string
  },
): Promise<{ lines: JournalLineInput[]; fundingIds: string[] }> {
  const lots = await loadRecoverableLots(tx, params.memberId)
  const deductions = planLotDeductions(lots, params.amount)
  const deducted = deductions.reduce((s, d) => s.plus(d.amount), ZERO)
  if (!roundMoney(deducted).equals(roundMoney(params.amount))) {
    throw err('STALE_STATE', 'The savings available for recovery changed. Refresh the preview and try again.')
  }

  const perPlan = new Map<string, Prisma.Decimal>()
  const fundingIds: string[] = []
  for (const d of deductions) {
    perPlan.set(d.savingsId, (perPlan.get(d.savingsId) ?? ZERO).plus(d.amount))
    const lot = await tx.savingsLot.findUniqueOrThrow({ where: { id: d.lotId } })
    let interestForfeited = false
    if (d.forfeitsInterest) {
      const reversed = await reverseLotAccruals(tx, lot.id, 'RECOVERY', params.actorId)
      if (lot.interestBearing || lot.forfeitReason !== LotForfeitReason.RECOVERY) {
        await tx.savingsLot.update({
          where: { id: lot.id },
          data: { interestBearing: false, forfeitedAt: new Date(), forfeitReason: LotForfeitReason.RECOVERY },
        })
      }
      interestForfeited = lot.interestBearing || reversed > 0
    }
    const funding = await tx.recoveryFunding.create({
      data: {
        caseId: params.caseId,
        actionId: params.actionId,
        source: params.source,
        payerId: params.memberId,
        savingsId: d.savingsId,
        savingsLotId: d.lotId,
        guaranteeReservationId: params.reservationId,
        amount: d.amount,
        interestForfeited,
      },
    })
    fundingIds.push(funding.id)
  }

  const lines: JournalLineInput[] = []
  for (const [savingsId, amount] of perPlan) {
    const plan = await tx.savings.findUniqueOrThrow({ where: { id: savingsId } })
    const newBalance = roundMoney(plan.currentBalance.minus(amount))
    if (newBalance.lt(0)) {
      throw err('STALE_STATE', 'A savings balance changed during recovery. Refresh and try again.')
    }
    const closePlan =
      newBalance.lte(0) &&
      (plan.status === SavingsStatus.ACTIVE || (await getAccruedInterest(tx, plan.id)).lte(0))
    await transition(tx.savings, plan.id, plan.status, {
      currentBalance: newBalance,
      ...(closePlan
        ? { status: SavingsStatus.WITHDRAWN, withdrawalKind: SavingsWithdrawalKind.RECOVERY, withdrawnAt: new Date() }
        : {}),
    })
    await recordAuditEvent(
      {
        actorId: params.actorId,
        affectedUserId: params.memberId,
        action: AuditAction.RECOVERY_SAVINGS_DEDUCTED,
        entityType: 'Savings',
        entityId: plan.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: plan.status, currentBalance: plan.currentBalance.toFixed(2) },
        afterState: {
          status: closePlan ? SavingsStatus.WITHDRAWN : plan.status,
          currentBalance: newBalance.toFixed(2),
        },
        metadata: { caseId: params.caseId, amount: roundMoney(amount).toFixed(2), source: params.source },
      },
      tx,
    )
    lines.push({
      accountType: LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY,
      debit: roundMoney(amount),
      credit: 0,
      memberId: params.memberId,
      accountRefType: 'SAVINGS',
      accountRefId: plan.id,
    })
  }
  return { lines, fundingIds }
}

async function executeStep(
  tx: Tx,
  ctx: {
    caseRow: { id: string; borrowerId: string; obligationId: string }
    obligation: RecoveryObligation
    step: RecoveryStepPlan
    attemptNumber: number
    actionId: string
    actorId: string
    valueDate: Date
    reservationId: string | null
    guarantorId: string | null
  },
): Promise<{ paymentId: string; journalEntryId: string }> {
  const { step, obligation } = ctx
  const isLoan = obligation.obligationType === RecoveryObligationType.LOAN_INSTALMENT
  const targetId = (isLoan ? obligation.loanId : obligation.eajoMemberId) as string
  const paymentNumber = await nextPaymentNumber(tx)
  const payment = await tx.payment.create({
    data: {
      paymentNumber,
      source: PaymentSource.RECOVERY,
      memberId: ctx.caseRow.borrowerId,
      totalConfirmedAmount: step.amount,
      valueDate: ctx.valueDate,
      status: PaymentStatus.CONFIRMED,
      confirmedById: ctx.actorId,
      idempotencyKey: `${recoveryExecutionKey(ctx.caseRow.id, ctx.attemptNumber)}:${step.source}`,
    },
  })

  // Debit side: where the money comes from.
  let debitLines: JournalLineInput[]
  if (step.source === 'WALLET') {
    debitLines = [
      {
        accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY,
        debit: step.amount,
        credit: 0,
        memberId: ctx.caseRow.borrowerId,
      },
    ]
    await tx.recoveryFunding.create({
      data: {
        caseId: ctx.caseRow.id,
        actionId: ctx.actionId,
        source: RecoveryFundingSource.WALLET,
        payerId: ctx.caseRow.borrowerId,
        amount: step.amount,
        paymentId: payment.id,
      },
    })
  } else {
    const isGuarantor = step.source === 'GUARANTOR_SAVINGS'
    const payerId = isGuarantor ? (ctx.guarantorId as string) : ctx.caseRow.borrowerId
    const res = await deductSavings(tx, {
      memberId: payerId,
      amount: step.amount,
      caseId: ctx.caseRow.id,
      actionId: ctx.actionId,
      source: isGuarantor ? RecoveryFundingSource.GUARANTOR_SAVINGS : RecoveryFundingSource.OWN_SAVINGS,
      reservationId: isGuarantor ? ctx.reservationId : null,
      actorId: ctx.actorId,
    })
    debitLines = res.lines
    await tx.recoveryFunding.updateMany({ where: { id: { in: res.fundingIds } }, data: { paymentId: payment.id } })
  }

  // Credit side: the obligation's receivables / liabilities, penalties → interest → principal.
  const eajoCredit = isLoan
    ? null
    : (await getEAjoContributionCreditAccounts(tx, [targetId])).get(targetId) ??
      LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY
  const creditLines: JournalLineInput[] = []
  const allocations: Array<{ componentType: PaymentComponentType; amount: Prisma.Decimal }> = []
  for (const [key, componentType] of COMPONENT_TYPES) {
    const amount = step.applied[key]
    if (amount.lte(0)) continue
    let accountType: LedgerAccountType
    let allocComponent = componentType
    if (isLoan) {
      accountType =
        key === 'penalty'
          ? LedgerAccountType.LOAN_PENALTY_RECEIVABLE
          : key === 'interest'
            ? LedgerAccountType.LOAN_INTEREST_RECEIVABLE
            : LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL
    } else if (key === 'penalty') {
      accountType = LedgerAccountType.EAJO_PENALTY_RECEIVABLE
    } else {
      accountType = eajoCredit as LedgerAccountType
      allocComponent = PaymentComponentType.CONTRIBUTION
    }
    creditLines.push({
      accountType,
      debit: 0,
      credit: amount,
      memberId: ctx.caseRow.borrowerId,
      accountRefType: isLoan ? 'LOAN' : 'EAJO',
      accountRefId: targetId,
    })
    allocations.push({ componentType: allocComponent, amount })
  }

  const entry = await postJournalEntry(tx, {
    sourceType: 'RECOVERY',
    sourceId: ctx.caseRow.id,
    idempotencyKey: `recovery-je:${ctx.caseRow.id}:${ctx.attemptNumber}:${step.source}`,
    description: `Recovery ${paymentNumber} (${step.source.toLowerCase().replace('_', ' ')}) for ${describeObligation(obligation)}`,
    effectiveDate: ctx.valueDate,
    postedById: ctx.actorId,
    lines: [...debitLines, ...creditLines],
  })
  await tx.recoveryFunding.updateMany({ where: { paymentId: payment.id }, data: { journalEntryId: entry.id } })

  for (const a of allocations) {
    await tx.paymentAllocation.create({
      data: {
        paymentId: payment.id,
        targetType: isLoan ? AllocationTargetType.LOAN : AllocationTargetType.EAJO,
        targetId,
        periodId: ctx.caseRow.obligationId,
        componentType: a.componentType,
        amount: a.amount,
        status: AllocationStatus.ACTIVE,
        journalEntryId: entry.id,
      },
    })
    if (isLoan) {
      await applyLoanAllocation(tx, { periodId: ctx.caseRow.obligationId, componentType: a.componentType, amount: a.amount })
    } else {
      await tx.eAjoContributionPeriod.update({
        where: { id: ctx.caseRow.obligationId },
        data:
          a.componentType === PaymentComponentType.PENALTY
            ? { penaltyPaid: { increment: a.amount } }
            : { contributionPaid: { increment: a.amount } },
      })
    }
  }

  if (step.source === 'GUARANTOR_SAVINGS' && ctx.reservationId) {
    const r = await tx.guaranteeReservation.findUniqueOrThrow({ where: { id: ctx.reservationId } })
    const newReserved = roundMoney(Prisma.Decimal.max(ZERO, r.reservedAmount.minus(step.amount)))
    await tx.guaranteeReservation.update({ where: { id: r.id }, data: { reservedAmount: newReserved } })
    await recordAuditEvent(
      {
        actorId: ctx.actorId,
        affectedUserId: r.guarantorId,
        action: AuditAction.RECOVERY_GUARANTEE_USED,
        entityType: 'GuaranteeReservation',
        entityId: r.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { reservedAmount: r.reservedAmount.toFixed(2) },
        afterState: { reservedAmount: newReserved.toFixed(2) },
        metadata: { caseId: ctx.caseRow.id, amount: step.amount.toFixed(2), paymentId: payment.id },
      },
      tx,
    )
  }
  return { paymentId: payment.id, journalEntryId: entry.id }
}

function sameAmount(a: DecimalValue, b: DecimalValue) {
  return roundMoney(a).equals(roundMoney(b))
}

/**
 * Executes an approved recovery attempt (§2.4 steps 4–7), atomically under the borrower's and the
 * guarantor's member locks. Idempotent per `recovery:{caseId}:{attempt}`: a rerun of the same
 * approval returns the first result and moves nothing; a concurrent duplicate is serialised by
 * the locks and then sees the stored attempt. Partial recovery leaves the case `EXECUTED` with the
 * residual due; a full recovery closes it as paid.
 */
export async function executeRecovery(input: ExecuteRecoveryInput, db: Db = prisma): Promise<ExecuteRecoveryResult> {
  requireStaffPermission(input.staff, AdminPermission.RECOVERY_EXECUTE)
  if (!Number.isInteger(input.attemptNumber) || input.attemptNumber < 1) {
    throw new AppError('VALIDATION_ERROR', 'Invalid execution attempt.', { statusCode: 400 })
  }
  const today = input.today ?? lagosToday()
  const valueDate = parseDateOnly(today)
  const key = recoveryExecutionKey(input.caseId, input.attemptNumber)

  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, input.caseId)

    const replay = await tx.recoveryAction.findUnique({ where: { idempotencyKey: key } })
    if (replay) {
      const d = (replay.details ?? {}) as Record<string, string | string[]>
      return {
        caseId: c.id,
        attemptNumber: input.attemptNumber,
        status: c.status,
        wallet: toDecimal((d.wallet as string) ?? '0'),
        ownSavings: toDecimal((d.ownSavings as string) ?? '0'),
        guarantor: toDecimal((d.guarantor as string) ?? '0'),
        total: roundMoney(replay.amount ?? ZERO),
        residual: toDecimal((d.residual as string) ?? '0'),
        paymentIds: (d.paymentIds as string[]) ?? [],
        journalEntryIds: (d.journalEntryIds as string[]) ?? [],
        idempotentReplay: true,
        singleOperator: replay.isSingleOperator,
        notices: [],
      }
    }

    if (!RECOVERY_EXECUTABLE_STATUSES.includes(c.status)) {
      throw err(
        'NOT_READY_FOR_EXECUTION',
        c.status === RecoveryCaseStatus.ON_HOLD
          ? 'This case is on hold.'
          : 'Recovery can only be approved after the final notice period has ended.',
      )
    }
    if (input.attemptNumber !== c.executionAttempts + 1) {
      throw err('STALE_STATE', 'This case changed since you opened it. Refresh and review the new preview.')
    }

    // ASSUMPTION A-19: the approver differs from the notice issuer when another eligible user exists.
    const dual = await enforceDualControl(
      {
        actor: input.staff,
        previousActorId: c.noticeIssuedById,
        requiredPermission: AdminPermission.RECOVERY_EXECUTE,
      },
      asDb(tx),
    )

    const preview = await buildPreview(tx, c.id, today, input.staff.id)
    if (preview.obligation.inReview) {
      throw err('OBLIGATION_IN_REVIEW', 'A receipt for this obligation is waiting for review. Review it first.')
    }
    const obligation = await loadObligationOrThrow(tx, c)
    if (!obligation.productOpen) throw err('INVALID_STATE', 'This loan or participation is no longer open.')

    const plan = input.confirmGuarantorStage ? preview.withGuarantor : preview.withoutGuarantor
    // P3-11 (§2.13 rule 4): recovering a settled (deceased/exited) member's debt from a guarantor
    // needs the OWNER's explicit approval.
    if (plan.guarantor.gt(0) && input.staff.role !== UserRole.OWNER) {
      const settlement = await findSettlementCaseForMember(tx, c.borrowerId)
      if (settlement) {
        throw err(
          'SETTLEMENT_GUARANTOR_OWNER_ONLY',
          `The borrower has settlement case ${settlement.caseNumber}: only the owner can approve recovery from the guarantor.`,
          403,
        )
      }
    }
    if (
      input.expected &&
      !(
        sameAmount(input.expected.wallet, plan.wallet) &&
        sameAmount(input.expected.ownSavings, plan.ownSavings) &&
        sameAmount(input.expected.guarantor, plan.guarantor)
      )
    ) {
      throw err('STALE_PREVIEW', 'The amounts changed since the preview was shown. Review the new preview and approve again.')
    }
    if (plan.total.lte(0)) {
      throw err('NOTHING_TO_RECOVER', 'There is no wallet credit or savings available to recover from.', 422)
    }

    const action = await addAction(tx, {
      caseId: c.id,
      type: RecoveryActionType.EXECUTED,
      actorId: input.staff.id,
      fromStatus: c.status,
      attemptNumber: input.attemptNumber,
      idempotencyKey: key,
      amount: plan.total,
      isSingleOperator: dual.singleOperator,
    })

    const paymentIds: string[] = []
    const journalEntryIds: string[] = []
    for (const step of plan.steps) {
      const res = await executeStep(tx, {
        caseRow: c,
        obligation,
        step,
        attemptNumber: input.attemptNumber,
        actionId: action.id,
        actorId: input.staff.id,
        valueDate,
        reservationId: preview.availability.reservationId,
        guarantorId: preview.availability.guarantorId,
      })
      paymentIds.push(res.paymentId)
      journalEntryIds.push(res.journalEntryId)
    }

    // The case records the attempt first; the lateness refresh below closes it if nothing is left.
    await transition(tx.recoveryCase, c.id, c.status, {
      status: RecoveryCaseStatus.EXECUTED,
      executionAttempts: input.attemptNumber,
      totalRecovered: roundMoney(c.totalRecovered.plus(plan.total)),
    })

    if (obligation.eajoMemberId) {
      await afterEAjoAllocationsChanged(tx, [obligation.eajoMemberId], { actorId: input.staff.id, today })
    }
    await recalculateLatenessInTx(tx, {
      obligationType: obligation.loanId ? 'LOAN' : 'EAJO',
      obligationId: (obligation.loanId ?? obligation.eajoMemberId) as string,
      asOf: today,
      actorId: input.staff.id,
    })
    const after = await loadCase(tx, c.id)
    const residual = plan.residualTotal

    const details = {
      wallet: plan.wallet.toFixed(2),
      ownSavings: plan.ownSavings.toFixed(2),
      guarantor: plan.guarantor.toFixed(2),
      guarantorStageConfirmed: input.confirmGuarantorStage,
      applied: {
        penalty: plan.applied.penalty.toFixed(2),
        interest: plan.applied.interest.toFixed(2),
        principal: plan.applied.principal.toFixed(2),
      },
      residual: residual.toFixed(2),
      paymentIds,
      journalEntryIds,
      valueDate: today,
    }
    await tx.recoveryAction.update({
      where: { id: action.id },
      data: { toStatus: after.status, details: details as Prisma.InputJsonValue },
    })
    await recordAuditEvent(
      {
        actorId: input.staff.id,
        actorRole: input.staff.role,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_CASE_EXECUTED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        isSingleOperator: dual.singleOperator,
        beforeState: { status: c.status },
        afterState: { status: after.status },
        metadata: { attemptNumber: input.attemptNumber, total: plan.total.toFixed(2), ...details },
      },
      tx,
    )

    const what = describeObligation(obligation)
    const parts: string[] = []
    if (plan.wallet.gt(0)) parts.push(`${formatNaira(plan.wallet)} from your wallet`)
    if (plan.ownSavings.gt(0)) parts.push(`${formatNaira(plan.ownSavings)} from your savings`)
    if (plan.guarantor.gt(0)) parts.push(`${formatNaira(plan.guarantor)} from your guarantor's savings`)
    const notices: RecoveryNotice[] = [
      {
        recipientId: c.borrowerId,
        event: 'RECOVERY_EXECUTED',
        link: borrowerLink(c),
        dedupeKey: `recovery-executed:${c.id}:${input.attemptNumber}`,
        subject: 'Overdue amount recovered',
        message:
          `${formatNaira(plan.total)} was recovered for your ${what}: ${parts.join(', ')}.` +
          (residual.gt(0) ? ` ${formatNaira(residual)} is still due.` : ' Nothing more is due on it.') +
          (plan.guarantor.gt(0)
            ? ' The use of your guarantor\'s savings is recorded in the app for reference and disputes; Crystal Kairos does not' +
              ' collect it for the guarantor, and you settle it with your guarantor yourselves.'
            : ''),
      },
    ]
    if (plan.guarantor.gt(0) && preview.availability.guarantorId) {
      notices.push({
        recipientId: preview.availability.guarantorId,
        event: 'RECOVERY_EXECUTED',
        link: { member: 'guarantees' },
        dedupeKey: `recovery-executed:${c.id}:${input.attemptNumber}`,
        subject: 'Your guaranteed savings were used',
        message:
          `${formatNaira(plan.guarantor)} of your reserved savings was used to recover an overdue ${what} of a ` +
          'member you guarantee, as allowed by the guarantee you accepted. The record is in the app (Guarantees page) for ' +
          'reference and disputes. Crystal Kairos does not collect this amount for you: you settle it with the member yourselves.',
      })
    }

    return {
      caseId: c.id,
      attemptNumber: input.attemptNumber,
      status: after.status,
      wallet: plan.wallet,
      ownSavings: plan.ownSavings,
      guarantor: plan.guarantor,
      total: plan.total,
      residual,
      paymentIds,
      journalEntryIds,
      idempotentReplay: false,
      singleOperator: dual.singleOperator,
      notices,
    }
  }, TX_OPTIONS)
}

/** Staff who should hear about new cases: owners and admins with RECOVERY_MANAGE. */
export async function getRecoveryManagerIds(db: Tx | Db = prisma): Promise<string[]> {
  const users = await db.user.findMany({
    where: {
      isActive: true,
      OR: [
        { role: UserRole.OWNER },
        {
          role: UserRole.ADMIN,
          adminPermissionGrants: { some: { permission: AdminPermission.RECOVERY_MANAGE } },
        },
      ],
    },
    select: { id: true },
  })
  return users.map((u) => u.id)
}

