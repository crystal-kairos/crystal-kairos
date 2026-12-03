import { Prisma } from '@/generated/prisma/client'
import {
  AllocationTargetType,
  BankReconciliationStatus,
  EAjoMemberStatus,
  LedgerAccountType,
  LoanStatus,
  PaymentSource,
  PaymentSubmissionStatus,
  SavingsStatus,
  SubmissionPurpose,
  UnidentifiedDepositStatus,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { roundMoney } from '@/lib/domain/money'
import { addDays, formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { normaliseBankReference } from '@/lib/domain/bank-reference'
import { csvCell } from '@/lib/domain/csv'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { lockSequence } from '@/lib/db/sequence'
import { transition } from '@/lib/db/concurrency'
import type { StaffActor } from '@/lib/authz/guards'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { postSuspenseDeposit, postSuspenseRefund } from '@/lib/services/ledger.service'
import { confirmPaymentSubmissionInTx, findConfirmedDuplicate } from '@/lib/services/payments.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { findDepositsLikeReceipt } from '@/lib/services/unidentified-deposit-match'

/*
 * Unidentified deposits and bank reconciliation (PR P3-10, D-20, ASSUMPTION A-20).
 *
 * Unidentified deposit:  UNMATCHED ──assign──▶ ASSIGNED   (SUSPENSE_MATCH payment, normal allocation)
 *                                  ──match───▶ MATCHED    (confirms a pending receipt from suspense)
 *                                  ──refund──▶ REFUNDED   (Dr SUSPENSE / Cr COOPERATIVE_CASH)
 *
 * Recording posts Dr COOPERATIVE_CASH / Cr SUSPENSE_UNIDENTIFIED once (idempotency key per
 * deposit). Each exit runs under the deposit's advisory lock and a conditional UNMATCHED → X
 * transition, so a deposit leaves suspense exactly once. Assignment and matching go through
 * `confirmPaymentSubmissionInTx` funded from SUSPENSE_UNIDENTIFIED, so allocation order, lateness,
 * savings lots and e-ajo hooks are the same as for any receipt and cash is never posted twice.
 * The money's value date is always the deposit's value date.
 *
 * Bank reconciliation: one record per statement date. The ledger side is the COOPERATIVE_CASH
 * balance at that date (journal entries by effective date); staff enter the statement closing
 * balance and tick each cash entry of the period they find on the statement.
 */

type Tx = Prisma.TransactionClient
type Db = Tx | typeof prisma

export const MIN_RECONCILIATION_REASON_LENGTH = 5
/** A difference or unticked items must be explained in at least this many characters. */
export const MIN_DIFFERENCE_EXPLANATION_LENGTH = 10

export type AssignTargetType = 'WALLET' | 'LOAN' | 'EAJO' | 'SAVINGS'

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

export function requireReason(reason: string | null | undefined, field = 'reason'): string {
  const r = reason?.trim() ?? ''
  if (r.length < MIN_RECONCILIATION_REASON_LENGTH) {
    throw new AppError('REASON_REQUIRED', 'Give a reason for this change.', {
      statusCode: 422,
      fieldErrors: { [field]: [`At least ${MIN_RECONCILIATION_REASON_LENGTH} characters`] },
    })
  }
  return r
}

export function requireText(value: string | null | undefined, field: string, label: string): string {
  const v = value?.trim() ?? ''
  if (!v) {
    throw new AppError('VALIDATION_ERROR', `${label} is required.`, {
      statusCode: 422,
      fieldErrors: { [field]: ['Required'] },
    })
  }
  return v
}

export function parseAmount(amount: Prisma.Decimal | number | string, field = 'amount', allowZeroOrNegative = false): Prisma.Decimal {
  let d: Prisma.Decimal
  try {
    d = new Prisma.Decimal(amount)
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Enter a valid amount.', { statusCode: 422, fieldErrors: { [field]: ['Invalid amount'] } })
  }
  if (!d.isFinite() || d.decimalPlaces() > 2) {
    throw new AppError('VALIDATION_ERROR', 'Enter an amount in naira and kobo (at most 2 decimal places).', {
      statusCode: 422,
      fieldErrors: { [field]: ['At most 2 decimal places'] },
    })
  }
  if (!allowZeroOrNegative && d.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'The amount must be greater than zero.', {
      statusCode: 422,
      fieldErrors: { [field]: ['Must be greater than zero'] },
    })
  }
  return roundMoney(d)
}

export function parseDate(value: Date | string, field: string, today: string): Date {
  let d: Date
  try {
    d = parseDateOnly(value)
  } catch {
    throw new AppError('INVALID_DATE', 'Enter a valid date.', { statusCode: 422, fieldErrors: { [field]: ['Invalid date'] } })
  }
  if (isNaN(d.getTime())) {
    throw new AppError('INVALID_DATE', 'Enter a valid date.', { statusCode: 422, fieldErrors: { [field]: ['Invalid date'] } })
  }
  if (formatDateOnly(d) > today) {
    throw new AppError('INVALID_DATE', 'The date cannot be in the future.', {
      statusCode: 422,
      fieldErrors: { [field]: ['Cannot be in the future'] },
    })
  }
  return d
}

async function lockDeposit(tx: Tx, depositId: string) {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== 'function') return
  const key = `unidentified-deposit:${depositId}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

async function lockReconciliation(tx: Tx, reconciliationId: string) {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== 'function') return
  const key = `bank-reconciliation:${reconciliationId}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

/** Loads the deposit under its lock and checks it is still in suspense. */
async function loadUnmatchedDeposit(tx: Tx, depositId: string) {
  await lockDeposit(tx, depositId)
  const deposit = await tx.unidentifiedDeposit.findUnique({ where: { id: depositId } })
  if (!deposit) throw new AppError('NOT_FOUND', 'Unidentified deposit not found.', { statusCode: 404 })
  if (deposit.status !== UnidentifiedDepositStatus.UNMATCHED) {
    throw new AppError(
      'STALE_STATE',
      `Deposit ${deposit.depositNumber} is already ${deposit.status.toLowerCase()}. Refresh the page.`,
      { statusCode: 409 },
    )
  }
  return deposit
}

/** An evidence file the actor uploaded and that is not attached to anything yet. */
export async function claimEvidence(tx: Tx, fileId: string, actorId: string, field: string) {
  const file = await tx.storedFile.findUnique({ where: { id: fileId } })
  if (!file || file.uploadedById !== actorId || file.associatedId) {
    throw new AppError('EVIDENCE_INVALID', 'The evidence file was not found. Upload it again.', {
      statusCode: 422,
      fieldErrors: { [field]: ['Upload the evidence again'] },
    })
  }
  return file
}

export async function bindEvidence(tx: Tx, fileId: string, associatedType: string, associatedId: string) {
  await tx.storedFile.update({ where: { id: fileId }, data: { associatedType, associatedId } })
}

// ---------------------------------------------------------------------------------------------
// unidentified deposits
// ---------------------------------------------------------------------------------------------

export interface RecordUnidentifiedDepositParams {
  actor: StaffActor
  amount: Prisma.Decimal | number | string
  valueDate: Date | string
  bankReference: string
  narration?: string | null
  senderName?: string | null
  evidenceFileId: string
  reason: string
  idempotencyKey: string
  today?: string
}

/**
 * Records a bank credit that has no matching receipt: posts Dr COOPERATIVE_CASH / Cr
 * SUSPENSE_UNIDENTIFIED once. Refused when the same credit (bank reference, amount and value date)
 * was already recorded as a deposit or confirmed as a receipt — that money is already in the ledger.
 */
export async function recordUnidentifiedDeposit(tx: Tx, params: RecordUnidentifiedDepositParams) {
  const today = params.today ?? lagosToday()
  const amount = parseAmount(params.amount)
  const valueDate = parseDate(params.valueDate, 'valueDate', today)
  const bankReference = requireText(params.bankReference, 'bankReference', 'The bank reference')
  const reason = requireReason(params.reason)
  const idempotencyKey = requireText(params.idempotencyKey, 'idempotencyKey', 'The request key')
  if (!normaliseBankReference(bankReference)) {
    throw new AppError('VALIDATION_ERROR', 'Enter the bank reference shown on the statement.', {
      statusCode: 422,
      fieldErrors: { bankReference: ['Letters or digits required'] },
    })
  }

  await lockSequence(tx, 'UDP') // also serialises the duplicate check below
  const existing = await tx.unidentifiedDeposit.findUnique({ where: { idempotencyKey } })
  if (existing) {
    if (!existing.amount.eq(amount) || existing.recordedById !== params.actor.id) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'This request was already used for a different deposit.', { statusCode: 409 })
    }
    return { deposit: existing, isReplay: true }
  }

  const [sameDeposit] = await findDepositsLikeReceipt(tx, { bankReference, amount, date: valueDate })
  if (sameDeposit) {
    throw new AppError(
      'DUPLICATE_DEPOSIT',
      `This bank credit was already recorded as ${sameDeposit.depositNumber}.`,
      { statusCode: 409 },
    )
  }
  const confirmedReceipt = await findConfirmedDuplicate(tx, {
    id: '',
    fileHash: null,
    bankReference,
    claimedAmount: amount,
    paidOn: valueDate,
  })
  if (confirmedReceipt) {
    throw new AppError(
      'DUPLICATE_PAYMENT',
      `This bank credit was already confirmed as receipt ${confirmedReceipt.submissionNumber}.`,
      { statusCode: 409 },
    )
  }

  await claimEvidence(tx, params.evidenceFileId, params.actor.id, 'evidenceFileId')

  const last = await tx.unidentifiedDeposit.findFirst({
    orderBy: { depositNumber: 'desc' },
    select: { depositNumber: true },
  })
  const depositNumber = formatSequentialNumber('UDP', nextSequenceAfter(last?.depositNumber))

  const created = await tx.unidentifiedDeposit.create({
    data: {
      depositNumber,
      amount,
      valueDate,
      bankReference,
      narration: params.narration?.trim() || null,
      senderName: params.senderName?.trim() || null,
      evidenceFileId: params.evidenceFileId,
      status: UnidentifiedDepositStatus.UNMATCHED,
      recordedById: params.actor.id,
      recordReason: reason,
      idempotencyKey,
    },
  })

  const entry = await postSuspenseDeposit(tx, {
    amount,
    depositId: created.id,
    effectiveDate: valueDate,
    idempotencyKey: `suspense-deposit:${created.id}`,
    postedById: params.actor.id,
    description: `Unidentified deposit ${depositNumber} (${bankReference})`,
  })
  const deposit = await tx.unidentifiedDeposit.update({
    where: { id: created.id },
    data: { depositJournalEntryId: entry.id },
  })
  await bindEvidence(tx, params.evidenceFileId, 'UNIDENTIFIED_DEPOSIT', created.id)

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_RECORDED,
      entityType: 'UnidentifiedDeposit',
      entityId: deposit.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        depositNumber,
        amount: amount.toFixed(2),
        valueDate: formatDateOnly(valueDate),
        bankReference,
        reason,
        journalEntryId: entry.id,
      },
    },
    tx,
  )
  return { deposit, isReplay: false }
}

/** Builds the submission targets for an assignment after checking the target is the member's. */
async function assignmentTargets(
  tx: Tx,
  memberId: string,
  target: { type: AssignTargetType; id?: string | null },
  amount: Prisma.Decimal,
): Promise<{ purpose: SubmissionPurpose; targets: { targetType: AllocationTargetType; targetId: string; requestedAmount: Prisma.Decimal }[] }> {
  const notFound = () =>
    new AppError('INVALID_TARGET', "Choose one of the member's open loans, e-ajo groups or savings plans.", {
      statusCode: 422,
      fieldErrors: { targetId: ['Not an open obligation of this member'] },
    })
  if (target.type === 'WALLET') return { purpose: SubmissionPurpose.WALLET_TOPUP, targets: [] }
  if (!target.id) throw notFound()

  if (target.type === 'LOAN') {
    const loan = await tx.loan.findFirst({
      where: { id: target.id, userId: memberId, status: { in: [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE] } },
      select: { id: true },
    })
    if (!loan) throw notFound()
    return {
      purpose: SubmissionPurpose.LOAN_REPAYMENT,
      targets: [{ targetType: AllocationTargetType.LOAN, targetId: loan.id, requestedAmount: amount }],
    }
  }
  if (target.type === 'EAJO') {
    const part = await tx.eAjoMember.findFirst({
      where: { id: target.id, userId: memberId, status: EAjoMemberStatus.ACTIVE },
      select: { id: true },
    })
    if (!part) throw notFound()
    return {
      purpose: SubmissionPurpose.EAJO_CONTRIBUTION,
      targets: [{ targetType: AllocationTargetType.EAJO, targetId: part.id, requestedAmount: amount }],
    }
  }
  const plan = await tx.savings.findFirst({
    where: { id: target.id, userId: memberId, status: { in: [SavingsStatus.PENDING, SavingsStatus.ACTIVE] } },
    select: { id: true, status: true },
  })
  if (!plan) throw notFound()
  return {
    purpose: plan.status === SavingsStatus.PENDING ? SubmissionPurpose.SAVINGS_FIRST_DEPOSIT : SubmissionPurpose.SAVINGS_DEPOSIT,
    targets: [{ targetType: AllocationTargetType.SAVINGS, targetId: plan.id, requestedAmount: amount }],
  }
}

export interface AssignUnidentifiedDepositParams {
  actor: StaffActor
  depositId: string
  memberId: string
  /** Defaults to the member's wallet; the normal allocation order applies within the target. */
  target?: { type: AssignTargetType; id?: string | null }
  reason: string
}

/**
 * Assigns a deposit in suspense to a member (§2.12 "Suspense assigned to a member"). Creates a
 * confirmed submission and a SUSPENSE_MATCH payment for the whole deposit, valued on the deposit's
 * value date and funded from SUSPENSE_UNIDENTIFIED; anything the target does not need goes to the
 * member's wallet, as for any receipt.
 */
export async function assignUnidentifiedDeposit(tx: Tx, params: AssignUnidentifiedDepositParams) {
  const reason = requireReason(params.reason)
  const deposit = await loadUnmatchedDeposit(tx, params.depositId)

  const member = await tx.user.findUnique({ where: { id: params.memberId }, select: { id: true, role: true, isActive: true } })
  if (!member) throw new AppError('NOT_FOUND', 'Member not found.', { statusCode: 404, fieldErrors: { memberId: ['Not found'] } })
  if (member.role !== UserRole.USER) {
    throw new AppError('STAFF_CANNOT_BE_MEMBER', 'Staff accounts cannot receive member money.', { statusCode: 422 })
  }
  if (!member.isActive) {
    throw new AppError('ACCOUNT_INACTIVE', "The member's account is not active. Refund the deposit or ask the owner.", {
      statusCode: 409,
    })
  }

  const target = params.target ?? { type: 'WALLET' as const }
  const { purpose, targets } = await assignmentTargets(tx, member.id, target, deposit.amount)

  await lockSequence(tx, 'SUB')
  const lastSub = await tx.paymentSubmission.findFirst({ orderBy: { submissionNumber: 'desc' }, select: { submissionNumber: true } })
  const submissionNumber = formatSequentialNumber('SUB', nextSequenceAfter(lastSub?.submissionNumber))
  const submission = await tx.paymentSubmission.create({
    data: {
      submissionNumber,
      memberId: member.id,
      purpose,
      claimedAmount: deposit.amount,
      paidOn: deposit.valueDate,
      bankReference: deposit.bankReference,
      payerAccountName: deposit.senderName,
      narration: `Unidentified deposit ${deposit.depositNumber} assigned by staff`,
      status: PaymentSubmissionStatus.SUBMITTED,
      targets: {
        create: targets.map((t) => ({ targetType: t.targetType, targetId: t.targetId, requestedAmount: t.requestedAmount })),
      },
    },
  })

  const confirmed = await confirmPaymentSubmissionInTx(
    tx,
    {
      submissionId: submission.id,
      confirmedById: params.actor.id,
      confirmedAmount: deposit.amount,
      valueDate: deposit.valueDate,
    },
    { source: PaymentSource.SUSPENSE_MATCH, unidentifiedDepositId: deposit.id },
  )

  await transition(
    tx.unidentifiedDeposit,
    deposit.id,
    UnidentifiedDepositStatus.UNMATCHED,
    {
      status: UnidentifiedDepositStatus.ASSIGNED,
      memberId: member.id,
      paymentId: confirmed.payment.id,
      resolvedById: params.actor.id,
      resolvedAt: new Date(),
      resolutionReason: reason,
    },
    'This deposit was already handled by someone else. Refresh the page.',
  )

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: member.id,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_ASSIGNED,
      entityType: 'UnidentifiedDeposit',
      entityId: deposit.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        depositNumber: deposit.depositNumber,
        amount: deposit.amount.toFixed(2),
        valueDate: formatDateOnly(deposit.valueDate),
        targetType: target.type,
        targetId: target.type === 'WALLET' ? null : target.id ?? null,
        submissionNumber,
        paymentId: confirmed.payment.id,
        paymentNumber: confirmed.payment.paymentNumber,
        reason,
      },
    },
    tx,
  )
  return { deposit: await tx.unidentifiedDeposit.findUniqueOrThrow({ where: { id: deposit.id } }), payment: confirmed.payment }
}

/**
 * Called by the payment reversal cascade (P3-09) for a `SUSPENSE_MATCH` payment. Reversing the
 * payment's journal already puts the money back in SUSPENSE_UNIDENTIFIED; this returns the
 * deposit to UNMATCHED so staff can assign, match or refund it again. Idempotent: a deposit that
 * is already UNMATCHED (or not linked to this payment) is left alone.
 */
export async function onSuspenseMatchedPaymentReversed(
  tx: Tx,
  params: { paymentId: string; actorId: string; reason: string },
) {
  const linked = await tx.unidentifiedDeposit.findUnique({ where: { paymentId: params.paymentId }, select: { id: true } })
  if (!linked) return null
  await lockDeposit(tx, linked.id)
  const deposit = await tx.unidentifiedDeposit.findUniqueOrThrow({ where: { id: linked.id } })
  if (deposit.status !== UnidentifiedDepositStatus.ASSIGNED && deposit.status !== UnidentifiedDepositStatus.MATCHED) {
    return null
  }

  await transition(
    tx.unidentifiedDeposit,
    deposit.id,
    deposit.status,
    {
      status: UnidentifiedDepositStatus.UNMATCHED,
      memberId: null,
      paymentId: null,
      matchedSubmissionId: null,
      resolvedById: null,
      resolvedAt: null,
      resolutionReason: null,
    },
    'This deposit changed while the payment was being reversed. Try again.',
  )

  await recordAuditEvent(
    {
      actorId: params.actorId,
      affectedUserId: deposit.memberId ?? undefined,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_RETURNED_TO_SUSPENSE,
      entityType: 'UnidentifiedDeposit',
      entityId: deposit.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: deposit.status },
      afterState: { status: UnidentifiedDepositStatus.UNMATCHED },
      metadata: {
        depositNumber: deposit.depositNumber,
        amount: deposit.amount.toFixed(2),
        paymentId: params.paymentId,
        matchedSubmissionId: deposit.matchedSubmissionId,
        reason: params.reason,
      },
    },
    tx,
  )
  return { depositId: deposit.id, previousStatus: deposit.status }
}

export interface MatchSuggestion {
  submissionId: string
  submissionNumber: string
  memberId: string
  memberName: string
  membershipNumber: string | null
  claimedAmount: string
  paidOn: string
  bankReference: string | null
  sameReference: boolean
  sameAmount: boolean
  dayGap: number
  score: number
}

/** Days either side of the deposit's value date within which a receipt is suggested. */
export const MATCH_SUGGESTION_DAY_WINDOW = 3

/**
 * Pending receipts that look like this deposit: the same bank reference (strongest), the same
 * amount, and a paid-on date close to the value date. Staff choose; nothing is matched automatically.
 */
export async function suggestMatchesForDeposit(db: Db, depositId: string, limit = 10): Promise<MatchSuggestion[]> {
  const deposit = await db.unidentifiedDeposit.findUnique({ where: { id: depositId } })
  if (!deposit) throw new AppError('NOT_FOUND', 'Unidentified deposit not found.', { statusCode: 404 })
  const ref = normaliseBankReference(deposit.bankReference)
  const from = addDays(deposit.valueDate, -MATCH_SUGGESTION_DAY_WINDOW)
  const to = addDays(deposit.valueDate, MATCH_SUGGESTION_DAY_WINDOW)

  const rows = await db.paymentSubmission.findMany({
    where: {
      status: PaymentSubmissionStatus.SUBMITTED,
      OR: [
        { claimedAmount: deposit.amount, paidOn: { gte: from, lte: to } },
        ...(ref ? [{ bankReference: { not: null }, paidOn: { gte: addDays(deposit.valueDate, -30), lte: addDays(deposit.valueDate, 30) } }] : []),
      ],
    },
    include: { member: { select: { name: true, membership: { select: { membershipNumber: true } } } } },
    take: 200,
  })

  const valueKey = formatDateOnly(deposit.valueDate)
  return rows
    .map((r) => {
      const sameReference = !!ref && normaliseBankReference(r.bankReference) === ref
      const sameAmount = r.claimedAmount.eq(deposit.amount)
      const dayGap = Math.abs(
        Math.round((parseDateOnly(formatDateOnly(r.paidOn)).getTime() - parseDateOnly(valueKey).getTime()) / 86_400_000),
      )
      const score = (sameReference ? 100 : 0) + (sameAmount ? 50 : 0) + Math.max(0, 10 - dayGap)
      return {
        submissionId: r.id,
        submissionNumber: r.submissionNumber,
        memberId: r.memberId,
        memberName: r.member.name,
        membershipNumber: r.member.membership?.membershipNumber ?? null,
        claimedAmount: r.claimedAmount.toFixed(2),
        paidOn: formatDateOnly(r.paidOn),
        bankReference: r.bankReference,
        sameReference,
        sameAmount,
        dayGap,
        score,
      }
    })
    .filter((s) => s.sameReference || (s.sameAmount && s.dayGap <= MATCH_SUGGESTION_DAY_WINDOW))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export interface MatchUnidentifiedDepositParams {
  actor: StaffActor
  depositId: string
  submissionId: string
  reason: string
}

/**
 * Matches a deposit to a member's pending receipt: confirms that receipt for the deposit's amount
 * on the deposit's value date, funded from suspense (the cash was posted when the deposit was
 * recorded). The receipt's own targets and the normal allocation order apply.
 */
export async function matchUnidentifiedDeposit(tx: Tx, params: MatchUnidentifiedDepositParams) {
  const reason = requireReason(params.reason)
  const deposit = await loadUnmatchedDeposit(tx, params.depositId)

  const submission = await tx.paymentSubmission.findUnique({
    where: { id: params.submissionId },
    include: { member: { select: { isActive: true } } },
  })
  if (!submission) throw new AppError('NOT_FOUND', 'Receipt not found.', { statusCode: 404 })
  if (submission.status !== PaymentSubmissionStatus.SUBMITTED) {
    throw new AppError('STALE_STATE', `Receipt ${submission.submissionNumber} is already ${submission.status.toLowerCase()}.`, {
      statusCode: 409,
    })
  }
  if (!submission.member.isActive) {
    throw new AppError('ACCOUNT_INACTIVE', "The member's account is not active. Refund the deposit or ask the owner.", {
      statusCode: 409,
    })
  }

  const valueDateNote =
    formatDateOnly(submission.paidOn) === formatDateOnly(deposit.valueDate)
      ? undefined
      : `Value date of unidentified deposit ${deposit.depositNumber}`
  const confirmed = await confirmPaymentSubmissionInTx(
    tx,
    {
      submissionId: submission.id,
      confirmedById: params.actor.id,
      confirmedAmount: deposit.amount,
      valueDate: deposit.valueDate,
      valueDateChangeReason: valueDateNote,
    },
    { source: PaymentSource.SUSPENSE_MATCH, unidentifiedDepositId: deposit.id },
  )

  await transition(
    tx.unidentifiedDeposit,
    deposit.id,
    UnidentifiedDepositStatus.UNMATCHED,
    {
      status: UnidentifiedDepositStatus.MATCHED,
      memberId: submission.memberId,
      paymentId: confirmed.payment.id,
      matchedSubmissionId: submission.id,
      resolvedById: params.actor.id,
      resolvedAt: new Date(),
      resolutionReason: reason,
    },
    'This deposit was already handled by someone else. Refresh the page.',
  )

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: submission.memberId,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_MATCHED,
      entityType: 'UnidentifiedDeposit',
      entityId: deposit.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        depositNumber: deposit.depositNumber,
        amount: deposit.amount.toFixed(2),
        claimedAmount: submission.claimedAmount.toFixed(2),
        valueDate: formatDateOnly(deposit.valueDate),
        submissionNumber: submission.submissionNumber,
        paymentId: confirmed.payment.id,
        paymentNumber: confirmed.payment.paymentNumber,
        reason,
      },
    },
    tx,
  )
  return { deposit: await tx.unidentifiedDeposit.findUniqueOrThrow({ where: { id: deposit.id } }), payment: confirmed.payment }
}

export interface RefundUnidentifiedDepositParams {
  actor: StaffActor
  depositId: string
  recipientName: string
  bankName: string
  accountNumber: string
  bankReference: string
  valueDate: Date | string
  evidenceFileId: string
  reason: string
  today?: string
}

/**
 * Records that a deposit was sent back to the sender (paid offline): posts Dr
 * SUSPENSE_UNIDENTIFIED / Cr COOPERATIVE_CASH once. The refund details live on the deposit
 * (ASSUMPTION A-20, OQ-28: the sender is usually not a member, so there is no member bank account
 * for a Disbursement row).
 */
export async function refundUnidentifiedDeposit(tx: Tx, params: RefundUnidentifiedDepositParams) {
  const today = params.today ?? lagosToday()
  const reason = requireReason(params.reason)
  const recipientName = requireText(params.recipientName, 'recipientName', "The recipient's account name")
  const bankName = requireText(params.bankName, 'bankName', 'The bank name')
  const accountNumber = requireText(params.accountNumber, 'accountNumber', 'The account number').replace(/\s+/g, '')
  if (!/^\d{10}$/.test(accountNumber)) {
    throw new AppError('VALIDATION_ERROR', 'Enter the 10-digit account number.', {
      statusCode: 422,
      fieldErrors: { accountNumber: ['10 digits'] },
    })
  }
  const bankReference = requireText(params.bankReference, 'bankReference', 'The transfer reference')
  const valueDate = parseDate(params.valueDate, 'valueDate', today)

  const deposit = await loadUnmatchedDeposit(tx, params.depositId)
  if (formatDateOnly(valueDate) < formatDateOnly(deposit.valueDate)) {
    throw new AppError('INVALID_DATE', 'The refund cannot be dated before the deposit arrived.', {
      statusCode: 422,
      fieldErrors: { valueDate: ['Before the deposit date'] },
    })
  }
  await claimEvidence(tx, params.evidenceFileId, params.actor.id, 'evidenceFileId')

  const entry = await postSuspenseRefund(tx, {
    amount: deposit.amount,
    depositId: deposit.id,
    effectiveDate: valueDate,
    idempotencyKey: `suspense-refund:${deposit.id}`,
    postedById: params.actor.id,
    description: `Unidentified deposit ${deposit.depositNumber} refunded (${bankReference})`,
  })

  await transition(
    tx.unidentifiedDeposit,
    deposit.id,
    UnidentifiedDepositStatus.UNMATCHED,
    {
      status: UnidentifiedDepositStatus.REFUNDED,
      refundRecipientName: recipientName,
      refundBankName: bankName,
      refundAccountNumber: accountNumber,
      refundBankReference: bankReference,
      refundValueDate: valueDate,
      refundEvidenceFileId: params.evidenceFileId,
      refundJournalEntryId: entry.id,
      resolvedById: params.actor.id,
      resolvedAt: new Date(),
      resolutionReason: reason,
    },
    'This deposit was already handled by someone else. Refresh the page.',
  )
  await bindEvidence(tx, params.evidenceFileId, 'UNIDENTIFIED_DEPOSIT_REFUND', deposit.id)

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.UNIDENTIFIED_DEPOSIT_REFUNDED,
      entityType: 'UnidentifiedDeposit',
      entityId: deposit.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        depositNumber: deposit.depositNumber,
        amount: deposit.amount.toFixed(2),
        valueDate: formatDateOnly(valueDate),
        bankName,
        accountNumber: maskAccountNumber(accountNumber),
        bankReference,
        journalEntryId: entry.id,
        reason,
      },
    },
    tx,
  )
  return { deposit: await tx.unidentifiedDeposit.findUniqueOrThrow({ where: { id: deposit.id } }), journalEntryId: entry.id }
}

/** Unmatched deposits whose value date is more than `unidentifiedDepositAlertDays` ago. */
export async function getAgeingUnmatchedDeposits(db: Db = prisma, today: string = lagosToday()) {
  const alertDays = await getSocietySetting('unidentifiedDepositAlertDays')
  const cutoff = addDays(today, -alertDays)
  const where = { status: UnidentifiedDepositStatus.UNMATCHED, valueDate: { lt: cutoff } }
  const [count, sum, oldest] = await Promise.all([
    db.unidentifiedDeposit.count({ where }),
    db.unidentifiedDeposit.aggregate({ where, _sum: { amount: true } }),
    db.unidentifiedDeposit.findFirst({ where, orderBy: { valueDate: 'asc' }, select: { valueDate: true } }),
  ])
  return {
    alertDays,
    count,
    totalAmount: roundMoney(sum._sum.amount ?? 0).toFixed(2),
    oldestValueDate: oldest ? formatDateOnly(oldest.valueDate) : null,
  }
}

// ---------------------------------------------------------------------------------------------
// bank reconciliation
// ---------------------------------------------------------------------------------------------

/** Ledger COOPERATIVE_CASH balance (debits − credits) of entries effective on or before `asOf`. */
export async function getLedgerCashBalance(db: Db, asOf: Date | string): Promise<Prisma.Decimal> {
  const agg = await db.journalLine.aggregate({
    where: { accountType: LedgerAccountType.COOPERATIVE_CASH, journalEntry: { effectiveDate: { lte: parseDateOnly(asOf) } } },
    _sum: { debit: true, credit: true },
  })
  return roundMoney(new Prisma.Decimal(agg._sum.debit ?? 0).minus(agg._sum.credit ?? 0))
}

export interface CashEntryView {
  journalEntryId: string
  effectiveDate: string
  sourceType: string
  category: string
  description: string
  /** Positive = money into the bank, negative = money out. */
  amount: string
  reference: string | null
  memberId: string | null
  memberName: string | null
  membershipNumber: string | null
  postedBy: string | null
  isReversal: boolean
}

const CATEGORY_LABELS: Record<string, string> = {
  PAYMENT: 'Receipt confirmed',
  PAYMENT_REVERSAL: 'Payment reversed',
  SUSPENSE_DEPOSIT: 'Unidentified deposit',
  SUSPENSE_REFUND: 'Deposit refund',
  WALLET_WITHDRAWAL: 'Wallet withdrawal',
  LOAN_DISBURSEMENT: 'Loan disbursement',
  SAVINGS_PAYOUT: 'Savings payout',
  SAVINGS_EARLY_WITHDRAWAL: 'Savings withdrawal',
  EAJO_PAYOUT: 'E-ajo payout',
  DISBURSEMENT: 'Disbursement',
  BANK_CHARGE: 'Bank charge',
  BANK_INTEREST: 'Bank interest',
}

/**
 * Every journal entry that moved COOPERATIVE_CASH with an effective date in [from, to], one row
 * per entry with its net cash amount and the reference staff will look for on the statement.
 */
export async function listCashEntries(db: Db, from: Date | string, to: Date | string): Promise<CashEntryView[]> {
  const lines = await db.journalLine.findMany({
    where: {
      accountType: LedgerAccountType.COOPERATIVE_CASH,
      journalEntry: { effectiveDate: { gte: parseDateOnly(from), lte: parseDateOnly(to) } },
    },
    select: {
      debit: true,
      credit: true,
      journalEntry: {
        select: {
          id: true,
          effectiveDate: true,
          sourceType: true,
          sourceId: true,
          description: true,
          reversalOfId: true,
          postedAt: true,
          postedBy: { select: { name: true } },
          lines: { where: { memberId: { not: null } }, select: { memberId: true }, take: 1 },
        },
      },
    },
  })

  const byEntry = new Map<string, { net: Prisma.Decimal; entry: (typeof lines)[number]['journalEntry'] }>()
  for (const l of lines) {
    const cur = byEntry.get(l.journalEntry.id)
    const delta = new Prisma.Decimal(l.debit).minus(l.credit)
    if (cur) cur.net = cur.net.plus(delta)
    else byEntry.set(l.journalEntry.id, { net: delta, entry: l.journalEntry })
  }
  const entries = [...byEntry.values()]
  const entryIds = entries.map((e) => e.entry.id)
  const sourceIds = entries.map((e) => e.entry.sourceId)

  const [payments, disbursements, deposits, bankPostings] = await Promise.all([
    db.payment.findMany({
      where: { id: { in: sourceIds } },
      select: { id: true, paymentNumber: true, memberId: true, submission: { select: { bankReference: true } } },
    }),
    db.disbursement.findMany({
      where: { OR: [{ journalEntryId: { in: entryIds } }, { id: { in: sourceIds } }] },
      select: { id: true, journalEntryId: true, disbursementNumber: true, bankReference: true, recipientUserId: true },
    }),
    db.unidentifiedDeposit.findMany({
      where: { OR: [{ depositJournalEntryId: { in: entryIds } }, { refundJournalEntryId: { in: entryIds } }] },
      select: { depositNumber: true, bankReference: true, refundBankReference: true, depositJournalEntryId: true, refundJournalEntryId: true },
    }),
    db.bankStatementPosting.findMany({
      where: { OR: [{ journalEntryId: { in: entryIds } }, { reversalJournalEntryId: { in: entryIds } }] },
      select: { postingNumber: true, bankReference: true, journalEntryId: true, reversalJournalEntryId: true },
    }),
  ])
  const paymentById = new Map(payments.map((p) => [p.id, p]))
  const disbByEntry = new Map(disbursements.filter((d) => d.journalEntryId).map((d) => [d.journalEntryId as string, d]))
  const disbById = new Map(disbursements.map((d) => [d.id, d]))

  const memberIds = new Set<string>()
  const rows = entries.map(({ net, entry }) => {
    let reference: string | null = null
    let memberId: string | null = entry.lines[0]?.memberId ?? null
    const payment = paymentById.get(entry.sourceId)
    const disb = disbByEntry.get(entry.id) ?? disbById.get(entry.sourceId)
    const dep = deposits.find((d) => d.depositJournalEntryId === entry.id || d.refundJournalEntryId === entry.id)
    const bank = bankPostings.find((b) => b.journalEntryId === entry.id || b.reversalJournalEntryId === entry.id)
    if (bank) {
      reference = [bank.postingNumber, bank.bankReference].filter(Boolean).join(' · ')
    } else if (dep) {
      reference =
        dep.refundJournalEntryId === entry.id
          ? `${dep.depositNumber} refund · ${dep.refundBankReference ?? ''}`.trim()
          : `${dep.depositNumber} · ${dep.bankReference}`
    } else if (payment) {
      reference = [payment.paymentNumber, payment.submission?.bankReference].filter(Boolean).join(' · ')
      memberId = payment.memberId
    } else if (disb) {
      reference = [disb.disbursementNumber, disb.bankReference].filter(Boolean).join(' · ')
      memberId = disb.recipientUserId
    }
    if (memberId) memberIds.add(memberId)
    return { net: roundMoney(net), entry, reference, memberId }
  })

  const members = await db.user.findMany({
    where: { id: { in: [...memberIds] } },
    select: { id: true, name: true, membership: { select: { membershipNumber: true } } },
  })
  const memberById = new Map(members.map((m) => [m.id, m]))

  return rows
    .filter((r) => !r.net.isZero())
    .sort((a, b) =>
      a.entry.effectiveDate.getTime() - b.entry.effectiveDate.getTime() || a.entry.postedAt.getTime() - b.entry.postedAt.getTime(),
    )
    .map((r) => ({
      journalEntryId: r.entry.id,
      effectiveDate: formatDateOnly(r.entry.effectiveDate),
      sourceType: r.entry.sourceType,
      category: r.entry.reversalOfId ? 'Reversal' : CATEGORY_LABELS[r.entry.sourceType] ?? r.entry.sourceType,
      description: r.entry.description,
      amount: r.net.toFixed(2),
      reference: r.reference,
      memberId: r.memberId,
      memberName: r.memberId ? memberById.get(r.memberId)?.name ?? null : null,
      membershipNumber: r.memberId ? memberById.get(r.memberId)?.membership?.membershipNumber ?? null : null,
      postedBy: r.entry.postedBy?.name ?? null,
      isReversal: !!r.entry.reversalOfId,
    }))
}

export interface OpenBankReconciliationParams {
  actor: StaffActor
  asOfDate: Date | string
  /** Defaults to the day after the previous statement date, else the first day of the month. */
  periodStart?: Date | string | null
  statementBalance: Prisma.Decimal | number | string
  notes?: string | null
  today?: string
}

/** Starts a reconciliation for a statement date (one per date). */
export async function openBankReconciliation(tx: Tx, params: OpenBankReconciliationParams) {
  const today = params.today ?? lagosToday()
  const asOfDate = parseDate(params.asOfDate, 'asOfDate', today)
  const statementBalance = parseAmount(params.statementBalance, 'statementBalance', true)

  let periodStart: Date
  if (params.periodStart) {
    periodStart = parseDate(params.periodStart, 'periodStart', today)
  } else {
    const previous = await tx.bankReconciliation.findFirst({
      where: { asOfDate: { lt: asOfDate } },
      orderBy: { asOfDate: 'desc' },
      select: { asOfDate: true },
    })
    const key = formatDateOnly(asOfDate)
    periodStart = previous ? addDays(previous.asOfDate, 1) : parseDateOnly(`${key.slice(0, 8)}01`)
  }
  if (formatDateOnly(periodStart) > formatDateOnly(asOfDate)) {
    throw new AppError('INVALID_DATE', 'The period must start on or before the statement date.', {
      statusCode: 422,
      fieldErrors: { periodStart: ['After the statement date'] },
    })
  }

  const existing = await tx.bankReconciliation.findUnique({ where: { asOfDate } })
  if (existing) {
    throw new AppError('ALREADY_EXISTS', `A reconciliation for ${formatDateOnly(asOfDate)} already exists.`, {
      statusCode: 409,
      fieldErrors: { asOfDate: ['Already reconciled or in progress'] },
    })
  }

  const ledgerBalance = await getLedgerCashBalance(tx, asOfDate)
  const rec = await tx.bankReconciliation.create({
    data: {
      periodStart,
      asOfDate,
      statementBalance,
      ledgerBalance,
      difference: ledgerBalance.minus(statementBalance),
      status: BankReconciliationStatus.OPEN,
      notes: params.notes?.trim() || null,
      createdById: params.actor.id,
    },
  })
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_RECONCILIATION_OPENED,
      entityType: 'BankReconciliation',
      entityId: rec.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        asOfDate: formatDateOnly(asOfDate),
        periodStart: formatDateOnly(periodStart),
        statementBalance: statementBalance.toFixed(2),
        ledgerBalance: ledgerBalance.toFixed(2),
        difference: rec.difference.toFixed(2),
      },
    },
    tx,
  )
  return rec
}

const EDITABLE: BankReconciliationStatus[] = [BankReconciliationStatus.OPEN, BankReconciliationStatus.DISCREPANCY]

async function loadEditable(tx: Tx, reconciliationId: string) {
  await lockReconciliation(tx, reconciliationId)
  const rec = await tx.bankReconciliation.findUnique({ where: { id: reconciliationId } })
  if (!rec) throw new AppError('NOT_FOUND', 'Reconciliation not found.', { statusCode: 404 })
  if (!EDITABLE.includes(rec.status)) {
    throw new AppError('STALE_STATE', 'This reconciliation is already closed as reconciled.', { statusCode: 409 })
  }
  return rec
}

/** Changes the statement balance or notes of an open reconciliation; refreshes the ledger side. */
export async function updateBankReconciliation(
  tx: Tx,
  params: { actor: StaffActor; reconciliationId: string; statementBalance?: Prisma.Decimal | number | string | null; notes?: string | null },
) {
  const rec = await loadEditable(tx, params.reconciliationId)
  const statementBalance =
    params.statementBalance === undefined || params.statementBalance === null
      ? rec.statementBalance
      : parseAmount(params.statementBalance, 'statementBalance', true)
  const ledgerBalance = await getLedgerCashBalance(tx, rec.asOfDate)
  const updated = await tx.bankReconciliation.update({
    where: { id: rec.id },
    data: {
      statementBalance,
      ledgerBalance,
      difference: ledgerBalance.minus(statementBalance),
      notes: params.notes === undefined ? rec.notes : params.notes?.trim() || null,
    },
  })
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_RECONCILIATION_UPDATED,
      entityType: 'BankReconciliation',
      entityId: rec.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        asOfDate: formatDateOnly(rec.asOfDate),
        oldStatementBalance: rec.statementBalance.toFixed(2),
        newStatementBalance: statementBalance.toFixed(2),
        ledgerBalance: ledgerBalance.toFixed(2),
        difference: updated.difference.toFixed(2),
      },
    },
    tx,
  )
  return updated
}

/** Ticks (or unticks) a cash entry of the period as found on the bank statement. */
export async function setReconciliationItemMatched(
  tx: Tx,
  params: { actor: StaffActor; reconciliationId: string; journalEntryId: string; matched: boolean },
) {
  const rec = await loadEditable(tx, params.reconciliationId)
  const entry = await tx.journalEntry.findUnique({
    where: { id: params.journalEntryId },
    select: { id: true, effectiveDate: true, lines: { where: { accountType: LedgerAccountType.COOPERATIVE_CASH }, select: { id: true } } },
  })
  const key = entry ? formatDateOnly(entry.effectiveDate) : ''
  if (
    !entry ||
    entry.lines.length === 0 ||
    key < formatDateOnly(rec.periodStart) ||
    key > formatDateOnly(rec.asOfDate)
  ) {
    throw new AppError('INVALID_TARGET', 'That entry is not a cash movement of this period.', { statusCode: 422 })
  }

  const existing = await tx.bankReconciliationItem.findUnique({
    where: { reconciliationId_journalEntryId: { reconciliationId: rec.id, journalEntryId: entry.id } },
  })
  if (params.matched && !existing) {
    await tx.bankReconciliationItem.create({
      data: { reconciliationId: rec.id, journalEntryId: entry.id, matchedById: params.actor.id },
    })
  } else if (!params.matched && existing) {
    await tx.bankReconciliationItem.delete({ where: { id: existing.id } })
  } else {
    return { changed: false }
  }
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_RECONCILIATION_ITEM_TICKED,
      entityType: 'BankReconciliation',
      entityId: rec.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: { journalEntryId: entry.id, matched: params.matched },
    },
    tx,
  )
  return { changed: true }
}

/**
 * Closes a reconciliation. RECONCILED needs a zero difference and every cash entry ticked, or an
 * explanation of the difference / unticked items. DISCREPANCY records a difference that is still
 * being investigated (notes required) and can later be closed as RECONCILED.
 */
export async function closeBankReconciliation(
  tx: Tx,
  params: { actor: StaffActor; reconciliationId: string; outcome: 'RECONCILED' | 'DISCREPANCY'; explanation?: string | null },
) {
  const rec = await loadEditable(tx, params.reconciliationId)
  const ledgerBalance = await getLedgerCashBalance(tx, rec.asOfDate)
  const difference = ledgerBalance.minus(rec.statementBalance)
  const entries = await listCashEntries(tx, rec.periodStart, rec.asOfDate)
  const ticked = new Set(
    (await tx.bankReconciliationItem.findMany({ where: { reconciliationId: rec.id }, select: { journalEntryId: true } })).map(
      (i) => i.journalEntryId,
    ),
  )
  const unticked = entries.filter((e) => !ticked.has(e.journalEntryId)).length
  const explanation = params.explanation?.trim() || null
  const needsExplanation = !difference.isZero() || unticked > 0

  if (params.outcome === 'RECONCILED') {
    if (needsExplanation && (!explanation || explanation.length < MIN_DIFFERENCE_EXPLANATION_LENGTH)) {
      throw new AppError(
        'UNEXPLAINED_DIFFERENCE',
        !difference.isZero()
          ? `The ledger and the statement differ by ₦${difference.toFixed(2)}. Explain the difference before marking it reconciled.`
          : `${unticked} cash entr${unticked === 1 ? 'y is' : 'ies are'} not ticked as on the statement. Explain why before marking it reconciled.`,
        { statusCode: 422, fieldErrors: { explanation: [`At least ${MIN_DIFFERENCE_EXPLANATION_LENGTH} characters`] } },
      )
    }
  } else {
    if (difference.isZero() && unticked === 0) {
      throw new AppError('NO_DISCREPANCY', 'There is no difference and every entry is ticked. Mark it reconciled.', {
        statusCode: 422,
      })
    }
    if (!explanation || explanation.length < MIN_DIFFERENCE_EXPLANATION_LENGTH) {
      throw new AppError('REASON_REQUIRED', 'Describe the discrepancy and what is being done about it.', {
        statusCode: 422,
        fieldErrors: { explanation: [`At least ${MIN_DIFFERENCE_EXPLANATION_LENGTH} characters`] },
      })
    }
  }

  const status = params.outcome === 'RECONCILED' ? BankReconciliationStatus.RECONCILED : BankReconciliationStatus.DISCREPANCY
  await transition(tx.bankReconciliation, rec.id, EDITABLE, {
    status,
    ledgerBalance,
    difference,
    differenceExplanation: explanation,
    closedById: params.actor.id,
    closedAt: new Date(),
  })
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_RECONCILIATION_CLOSED,
      entityType: 'BankReconciliation',
      entityId: rec.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        asOfDate: formatDateOnly(rec.asOfDate),
        status,
        statementBalance: rec.statementBalance.toFixed(2),
        ledgerBalance: ledgerBalance.toFixed(2),
        difference: difference.toFixed(2),
        untickedEntries: unticked,
        explanation,
      },
    },
    tx,
  )
  return tx.bankReconciliation.findUniqueOrThrow({ where: { id: rec.id } })
}

/** Everything the reconciliation screen shows for one statement date. */
export async function getBankReconciliationView(db: Db, reconciliationId: string) {
  const rec = await db.bankReconciliation.findUnique({
    where: { id: reconciliationId },
    include: {
      createdBy: { select: { name: true } },
      closedBy: { select: { name: true } },
      items: { select: { journalEntryId: true, matchedAt: true, matchedBy: { select: { name: true } } } },
    },
  })
  if (!rec) throw new AppError('NOT_FOUND', 'Reconciliation not found.', { statusCode: 404 })

  const [liveLedger, entries, depositsInPeriod, openDeposits, bankPostingsInPeriod] = await Promise.all([
    getLedgerCashBalance(db, rec.asOfDate),
    listCashEntries(db, rec.periodStart, rec.asOfDate),
    db.unidentifiedDeposit.findMany({
      where: { valueDate: { gte: rec.periodStart, lte: rec.asOfDate } },
      orderBy: { valueDate: 'asc' },
      select: { id: true, depositNumber: true, amount: true, valueDate: true, bankReference: true, status: true },
    }),
    db.unidentifiedDeposit.aggregate({
      where: { status: UnidentifiedDepositStatus.UNMATCHED, valueDate: { lte: rec.asOfDate } },
      _count: { _all: true },
      _sum: { amount: true },
    }),
    // P3-10B: bank charges / interest dated in the period (drafts are not in the ledger yet)
    db.bankStatementPosting.findMany({
      where: { valueDate: { gte: rec.periodStart, lte: rec.asOfDate } },
      orderBy: [{ valueDate: 'asc' }, { postingNumber: 'asc' }],
      select: { id: true, postingNumber: true, kind: true, amount: true, valueDate: true, statementNarration: true, status: true },
    }),
  ])
  const tickedBy = new Map(rec.items.map((i) => [i.journalEntryId, i]))
  const rows = entries.map((e) => {
    const tick = tickedBy.get(e.journalEntryId)
    return { ...e, matched: !!tick, matchedBy: tick?.matchedBy.name ?? null }
  })
  const unmatched = rows.filter((r) => !r.matched)
  const sum = (list: typeof rows, sign: 1 | -1) =>
    roundMoney(
      list.reduce((s, r) => {
        const v = new Prisma.Decimal(r.amount)
        return sign === 1 ? (v.gt(0) ? s.plus(v) : s) : v.lt(0) ? s.plus(v.neg()) : s
      }, new Prisma.Decimal(0)),
    ).toFixed(2)

  return {
    id: rec.id,
    periodStart: formatDateOnly(rec.periodStart),
    asOfDate: formatDateOnly(rec.asOfDate),
    status: rec.status,
    statementBalance: rec.statementBalance.toFixed(2),
    savedLedgerBalance: rec.ledgerBalance.toFixed(2),
    liveLedgerBalance: liveLedger.toFixed(2),
    /** Ledger − statement, from the live ledger balance. */
    difference: liveLedger.minus(rec.statementBalance).toFixed(2),
    /** True when entries were posted with an earlier date after the record was saved or closed. */
    ledgerChangedSinceSaved: !liveLedger.eq(rec.ledgerBalance),
    notes: rec.notes,
    differenceExplanation: rec.differenceExplanation,
    createdBy: rec.createdBy.name,
    createdAt: rec.createdAt.toISOString(),
    closedBy: rec.closedBy?.name ?? null,
    closedAt: rec.closedAt?.toISOString() ?? null,
    entries: rows,
    totals: {
      moneyIn: sum(rows, 1),
      moneyOut: sum(rows, -1),
      entryCount: rows.length,
      unmatchedCount: unmatched.length,
      unmatchedIn: sum(unmatched, 1),
      unmatchedOut: sum(unmatched, -1),
    },
    depositsInPeriod: depositsInPeriod.map((d) => ({
      id: d.id,
      depositNumber: d.depositNumber,
      amount: d.amount.toFixed(2),
      valueDate: formatDateOnly(d.valueDate),
      bankReference: d.bankReference,
      status: d.status,
    })),
    bankPostingsInPeriod: bankPostingsInPeriod.map((b) => ({
      id: b.id,
      postingNumber: b.postingNumber,
      kind: b.kind,
      amount: b.amount.toFixed(2),
      valueDate: formatDateOnly(b.valueDate),
      statementNarration: b.statementNarration,
      status: b.status,
    })),
    suspense: {
      unmatchedCount: openDeposits._count._all,
      unmatchedAmount: roundMoney(openDeposits._sum.amount ?? 0).toFixed(2),
    },
  }
}

/**
 * §4.3 daily reconciliation export: one row per cash movement (payment/disbursement/deposit) with
 * its reference, member number, amount, value date, category, who posted it and the journal entry.
 * No names, emails or account numbers beyond the member number.
 */
export async function buildReconciliationExportCsv(db: Db, from: Date | string, to: Date | string): Promise<string> {
  const rows = await listCashEntries(db, from, to)
  const header = ['value_date', 'category', 'reference', 'member_number', 'amount', 'posted_by', 'journal_entry_id', 'source_type', 'source_description']
  const lines = rows.map((r) =>
    [r.effectiveDate, r.category, r.reference, r.membershipNumber, r.amount, r.postedBy, r.journalEntryId, r.sourceType, r.description]
      .map(csvCell)
      .join(','),
  )
  return [header.join(','), ...lines].join('\n') + '\n'
}
