/**
 * Member settlement cases — death and exit (P3-11, §2.13, D-18, A-16).
 *
 * Lifecycle (§4.1, state-machines §2.11):
 *   OPEN → AWAITING_CLAIM → COMPUTED → APPROVED → PAYING → CLOSED, or CANCELLED (OWNER, before
 *   approval). COMPUTED may be recomputed; APPROVED goes straight to CLOSED when nothing is payable.
 *
 * - Opening (OWNER or SETTLEMENTS_MANAGE) freezes the member: the account is deactivated with
 *   reason DECEASED / EXITED / OTHER, sessions are revoked, open wallet withdrawals are rejected
 *   (holds released) and no new product, payout or withdrawal may start (`settlement-freeze.ts`).
 *   From the event date no late penalty accrues and no savings interest is forfeited (A-16): the
 *   lateness engine reads the case's event date.
 * - Computing (SETTLEMENTS_MANAGE) snapshots balances and obligations: savings principal and the
 *   interest accrued up to the event date, wallet, e-ajo contributions held, loans/advances/
 *   penalties/fees owed, guarantees the member gives, and anything that blocks approval.
 * - Approval (OWNER only; step-up in the action) executes exactly that computation in one
 *   transaction: savings and e-ajo contributions held move to the wallet, the wallet pays the
 *   obligations through the normal wallet waterfall (loans → e-ajo → fees, penalty → interest →
 *   principal), and what is left is raised as MEMBER_SETTLEMENT_PAYABLE (§2.12).
 * - Payees (next of kin or the member) share the net amount by percentage (exactly 100%); bank
 *   details are verified server-side. Each payout is a MEMBER_SETTLEMENT Disbursement recorded
 *   with evidence, value date and bank reference: Dr MEMBER_SETTLEMENT_PAYABLE / Cr cash, once.
 * - Closing needs every payee paid, the payable cleared, no obligation left (paid, recovered from a
 *   guarantor with the OWNER's approval, or written off by the OWNER) and no guarantee still held
 *   on the member's savings. The account stays deactivated.
 */
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  DisbursementPurpose,
  DisbursementStatus,
  EAjoMemberStatus,
  EAjoPayoutStatus,
  FeeStatus,
  GuaranteeState,
  LedgerAccountType,
  LoanStatus,
  NotificationEventType,
  PaymentSubmissionStatus,
  Relationship,
  SavingsStatus,
  SavingsWithdrawalKind,
  SettlementCaseStatus,
  SettlementCaseType,
  SettlementContactMethod,
  SettlementDocumentKind,
  SettlementPayeeStatus,
  UserDeactivationReason,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { lockSequence } from '@/lib/db/sequence'
import { isBefore, lagosToday, parseDateOnly, toLagosDateString } from '@/lib/domain/dates'
import { roundMoney, toDecimal, type DecimalValue } from '@/lib/domain/money'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { splitSettlementAmount, validatePayeePercentages } from '@/lib/domain/settlement'
import { enforceDualControl, type StaffActor } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { postJournalEntry, reverseJournalEntry } from '@/lib/services/ledger.service'
import { getWalletSummary, applyWalletInTx, type WalletTargetInput } from '@/lib/services/wallet.service'
import { cancelEAjoParticipant, getEAjoParticipantLedgerBalance } from '@/lib/services/eajo.service'
import { accrueSavingsPlanInterest, matureSavingsPlan } from '@/lib/services/savings.service'
import { recalculateLatenessInTx } from '@/lib/services/lateness.service'
import { rejectWalletWithdrawal } from '@/lib/services/withdrawal.service'
import { getEAjoPeriodOutstanding, getLoanInstalmentOutstanding } from '@/lib/services/schedules.service'
import { getFeeOutstanding } from '@/lib/services/loans.service'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'
import { bankProvider } from '@/lib/banking/paystack.provider'
import { checkNameSimilarity, type IBankProvider } from '@/lib/banking/provider'
import { revokeAllTrustedDevices } from '@/lib/services/trusted-device.service'
import { TrustedDeviceRevokeReason } from '@/lib/domain/trusted-device'

type Tx = Prisma.TransactionClient
type Db = typeof prisma

const ZERO = new Prisma.Decimal(0)
export const SETTLEMENT_TX_OPTIONS = { maxWait: 10000, timeout: 60000 }

/** Loan statuses that still carry a schedule (debts of the member). */
const OWED_LOAN_STATUSES: LoanStatus[] = [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE, LoanStatus.DEFAULTED]
const PRE_DISBURSEMENT_LOAN_STATUSES: LoanStatus[] = [
  LoanStatus.PENDING,
  LoanStatus.APPROVED,
  LoanStatus.AWAITING_RECONSENT,
  LoanStatus.ACCEPTED,
]
const ACTIVE_GUARANTEE_STATES: GuaranteeState[] = [
  GuaranteeState.PENDING,
  GuaranteeState.CONSENTED,
  GuaranteeState.AWAITING_RECONSENT,
]
const REFUNDABLE_PAYOUT_STATUSES: EAjoPayoutStatus[] = [
  EAjoPayoutStatus.NOT_ELIGIBLE,
  EAjoPayoutStatus.ELIGIBLE,
  EAjoPayoutStatus.HELD,
]
const COMPUTABLE: SettlementCaseStatus[] = [
  SettlementCaseStatus.OPEN,
  SettlementCaseStatus.AWAITING_CLAIM,
  SettlementCaseStatus.COMPUTED,
]
const PAYEE_EDITABLE: SettlementCaseStatus[] = [
  SettlementCaseStatus.OPEN,
  SettlementCaseStatus.AWAITING_CLAIM,
  SettlementCaseStatus.COMPUTED,
  SettlementCaseStatus.APPROVED,
]

export const SETTLEMENT_TYPE_LABEL: Record<SettlementCaseType, string> = {
  DECEASED: 'Death',
  EXIT: 'Exit',
  OTHER: 'Other',
}

function err(code: string, message: string, statusCode = 409, fieldErrors?: Record<string, string[]>) {
  return new AppError(code, message, { statusCode, fieldErrors })
}

function money(v: DecimalValue): string {
  return roundMoney(v).toFixed(2)
}

function requireText(value: string | null | undefined, field: string, label: string, min = 3, max = 2000): string {
  const t = (value ?? '').trim()
  if (t.length < min) throw err('VALIDATION_ERROR', `${label} is required.`, 400, { [field]: [`Enter ${label.toLowerCase()}`] })
  if (t.length > max) throw err('VALIDATION_ERROR', `${label} is too long.`, 400, { [field]: ['Too long'] })
  return t
}

function parseDay(value: string | Date, field: string, today: string, label: string): string {
  let iso: string
  try {
    iso = toLagosDateString(parseDateOnly(value))
  } catch {
    throw err('VALIDATION_ERROR', `${label} is not a valid date.`, 400, { [field]: ['Use a valid date'] })
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    throw err('VALIDATION_ERROR', `${label} is not a valid date.`, 400, { [field]: ['Use a valid date'] })
  }
  if (iso > today) throw err('FUTURE_DATE_NOT_ALLOWED', `${label} cannot be in the future.`, 400, { [field]: ['Cannot be in the future'] })
  return iso
}

/** OWNER, or ADMIN holding SETTLEMENTS_MANAGE. */
export function assertCanManageSettlements(actor: StaffActor) {
  if (!hasPermissionInSet(actor.role, actor.permissions, AdminPermission.SETTLEMENTS_MANAGE)) {
    throw err('FORBIDDEN', 'You do not have permission to manage settlement cases.', 403)
  }
}

function assertOwner(actor: StaffActor, what: string) {
  if (actor.role !== UserRole.OWNER) throw err('OWNER_REQUIRED', `${what} needs the owner.`, 403)
}

function deactivationReasonFor(type: SettlementCaseType): UserDeactivationReason {
  if (type === SettlementCaseType.DECEASED) return UserDeactivationReason.DECEASED
  if (type === SettlementCaseType.EXIT) return UserDeactivationReason.EXITED
  return UserDeactivationReason.OTHER
}

async function lockCase(tx: Tx, caseId: string) {
  const preview = await tx.memberSettlementCase.findUnique({ where: { id: caseId }, select: { memberId: true } })
  if (!preview) throw err('NOT_FOUND', 'Settlement case not found.', 404)
  await lockMembers(tx, [preview.memberId])
  return tx.memberSettlementCase.findUniqueOrThrow({ where: { id: caseId } })
}

async function audit(
  tx: Tx,
  c: { id: string; memberId: string; caseNumber: string },
  actor: StaffActor,
  event: string,
  extra: {
    fromStatus?: SettlementCaseStatus | null
    toStatus?: SettlementCaseStatus | null
    metadata?: Record<string, unknown>
    isSingleOperator?: boolean
    action?: string
  } = {},
) {
  await recordAuditEvent(
    {
      actorId: actor.id,
      actorRole: actor.role,
      affectedUserId: c.memberId,
      action: extra.action ?? AuditAction.SETTLEMENT_CASE_ACTION,
      entityType: 'MemberSettlementCase',
      entityId: c.id,
      outcome: AuditOutcome.SUCCESS,
      isSingleOperator: extra.isSingleOperator,
      beforeState: extra.fromStatus ? { status: extra.fromStatus } : undefined,
      afterState: extra.toStatus ? { status: extra.toStatus } : undefined,
      metadata: { event, caseNumber: c.caseNumber, ...(extra.metadata ?? {}) },
    },
    tx,
  )
}

/** Staff notice (SETTLEMENT_CASE_ACTION) to the owners and SETTLEMENTS_MANAGE staff, except the actor. */
async function notifyStaff(tx: Tx, c: { id: string; caseNumber: string }, actorId: string, key: string, title: string, message: string) {
  const recipients = (await getStaffRecipientIds([AdminPermission.SETTLEMENTS_MANAGE], tx)).filter((id) => id !== actorId)
  if (recipients.length === 0) return
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.SETTLEMENT_CASE_ACTION,
    recipientIds: recipients,
    title,
    message,
    link: { staff: `/admin/settlements/${c.id}` },
    dedupeKey: `settlement:${c.id}:${key}`,
    triggeredBy: actorId,
  })
}

// =============================================================================================
// Open, awaiting claim, cancel
// =============================================================================================

export interface OpenSettlementCaseParams {
  actor: StaffActor
  memberId: string
  type: SettlementCaseType
  eventDate: string
  reason: string
  notes?: string | null
  today?: string
}

export async function openSettlementCase(tx: Tx, params: OpenSettlementCaseParams) {
  assertCanManageSettlements(params.actor)
  const today = params.today ?? lagosToday()
  if (!Object.values(SettlementCaseType).includes(params.type)) {
    throw err('VALIDATION_ERROR', 'Choose the type of case.', 400, { type: ['Choose a type'] })
  }
  const eventDate = parseDay(params.eventDate, 'eventDate', today, 'The date of death or exit')
  const reason = requireText(params.reason, 'reason', 'A reason')
  const notes = params.notes?.trim() || null

  await lockMembers(tx, [params.memberId])
  const member = await tx.user.findUnique({
    where: { id: params.memberId },
    select: { id: true, name: true, role: true, isActive: true, deactivationReason: true, deactivatedAt: true, deactivatedById: true },
  })
  if (!member) throw err('NOT_FOUND', 'Member not found.', 404)
  if (member.role !== UserRole.USER) {
    throw err('STAFF_CANNOT_BE_MEMBER', 'Staff accounts have no membership to settle.', 422)
  }
  const existing = await tx.memberSettlementCase.findFirst({
    where: { memberId: member.id, status: { not: SettlementCaseStatus.CANCELLED } },
    select: { caseNumber: true },
  })
  if (existing) throw err('SETTLEMENT_CASE_EXISTS', `This member already has settlement case ${existing.caseNumber}.`)

  await lockSequence(tx, 'SET')
  const last = await tx.memberSettlementCase.findFirst({ orderBy: { caseNumber: 'desc' }, select: { caseNumber: true } })
  const caseNumber = formatSequentialNumber('SET', nextSequenceAfter(last?.caseNumber))

  const created = await tx.memberSettlementCase.create({
    data: {
      caseNumber,
      memberId: member.id,
      type: params.type,
      eventDate: parseDateOnly(eventDate),
      reason,
      notes,
      openedById: params.actor.id,
      priorIsActive: member.isActive,
      priorDeactivationReason: member.deactivationReason,
      priorDeactivatedAt: member.deactivatedAt,
      priorDeactivatedById: member.deactivatedById,
      idempotencyKey: `settlement-case:${member.id}:${caseNumber}`,
    },
  })

  // Freeze: login blocked (isActive), sessions revoked (sessionVersion + UserSession).
  await tx.user.update({
    where: { id: member.id },
    data: {
      isActive: false,
      deactivatedAt: new Date(),
      deactivatedById: params.actor.id,
      deactivationReason: deactivationReasonFor(params.type),
      sessionVersion: { increment: 1 },
    },
  })
  await tx.userSession.updateMany({ where: { userId: member.id, revokedAt: null }, data: { revokedAt: new Date() } })
  // UF-04: the frozen account loses every trusted device.
  await revokeAllTrustedDevices(tx, {
    userId: member.id,
    reason: TrustedDeviceRevokeReason.ACCOUNT_DEACTIVATED,
    actorId: params.actor.id,
  })

  // Open wallet withdrawals are rejected so their holds are released (P3-08 hand-over).
  const withdrawals = await tx.walletWithdrawal.findMany({
    where: { memberId: member.id, status: { in: [WalletWithdrawalStatus.REQUESTED, WalletWithdrawalStatus.APPROVED] } },
    select: { id: true },
  })
  for (const w of withdrawals) {
    await rejectWalletWithdrawal(tx, {
      withdrawalId: w.id,
      actor: params.actor,
      reason: `Settlement case ${caseNumber} opened`,
    })
  }

  // Penalties stop from the event date: reverse anything accrued on or after it now.
  await refreshMemberLateness(tx, member.id, params.actor.id, today)

  await audit(tx, created, params.actor, 'OPENED', {
    toStatus: SettlementCaseStatus.OPEN,
    metadata: { type: params.type, eventDate, withdrawalsRejected: withdrawals.length, wasActive: member.isActive },
  })
  await notifyStaff(
    tx,
    created,
    params.actor.id,
    'opened',
    `Settlement case ${caseNumber} opened`,
    `A ${SETTLEMENT_TYPE_LABEL[params.type].toLowerCase()} settlement case was opened for ${member.name} (event date ${eventDate}). The account is frozen.`,
  )
  return created
}

/** Re-runs the lateness engine for every obligation of the member (penalty stop / restart). */
async function refreshMemberLateness(tx: Tx, memberId: string, actorId: string, today: string) {
  const loans = await tx.loan.findMany({ where: { userId: memberId, status: { in: OWED_LOAN_STATUSES } }, select: { id: true } })
  for (const l of loans) {
    await recalculateLatenessInTx(tx, { obligationType: 'LOAN', obligationId: l.id, asOf: today, actorId })
  }
  const eajo = await tx.eAjoMember.findMany({
    where: { userId: memberId, status: EAjoMemberStatus.ACTIVE },
    select: { id: true },
  })
  for (const e of eajo) {
    await recalculateLatenessInTx(tx, { obligationType: 'EAJO', obligationId: e.id, asOf: today, actorId })
  }
  const savings = await tx.savings.findMany({
    where: { userId: memberId, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED] } },
    select: { id: true },
  })
  for (const s of savings) {
    await recalculateLatenessInTx(tx, { obligationType: 'SAVINGS', obligationId: s.id, asOf: today, actorId })
  }
}

export async function markAwaitingClaim(tx: Tx, params: { actor: StaffActor; caseId: string; note?: string | null }) {
  assertCanManageSettlements(params.actor)
  const c = await lockCase(tx, params.caseId)
  await transition(
    tx.memberSettlementCase,
    c.id,
    SettlementCaseStatus.OPEN,
    { status: SettlementCaseStatus.AWAITING_CLAIM, awaitingClaimAt: new Date() },
    'Only an open case can be marked as waiting for the claim.',
  )
  await audit(tx, c, params.actor, 'AWAITING_CLAIM', {
    fromStatus: c.status,
    toStatus: SettlementCaseStatus.AWAITING_CLAIM,
    metadata: { note: params.note?.trim() || null },
  })
}

/**
 * OWNER cancels a case opened in error (before approval, so no money moved). The member's earlier
 * account state is restored and the lateness engine catches up penalties from the event date.
 */
export async function cancelSettlementCase(
  tx: Tx,
  params: { actor: StaffActor; caseId: string; reason: string; today?: string },
) {
  assertOwner(params.actor, 'Cancelling a settlement case')
  const reason = requireText(params.reason, 'reason', 'A reason')
  const today = params.today ?? lagosToday()
  const c = await lockCase(tx, params.caseId)
  if (!COMPUTABLE.includes(c.status)) {
    throw err('INVALID_STATE', 'A case can be cancelled only before its figures are approved.')
  }
  await transition(tx.memberSettlementCase, c.id, c.status, {
    status: SettlementCaseStatus.CANCELLED,
    cancelledAt: new Date(),
    cancelledById: params.actor.id,
    cancelReason: reason,
  })
  await tx.user.update({
    where: { id: c.memberId },
    data: c.priorIsActive
      ? { isActive: true, deactivatedAt: null, deactivatedById: null, deactivationReason: null, sessionVersion: { increment: 1 } }
      : {
          isActive: false,
          deactivatedAt: c.priorDeactivatedAt,
          deactivatedById: c.priorDeactivatedById,
          deactivationReason: c.priorDeactivationReason,
        },
  })
  // Penalties resume (the engine re-accrues the days it skipped).
  await refreshMemberLateness(tx, c.memberId, params.actor.id, today)
  await audit(tx, c, params.actor, 'CANCELLED', {
    fromStatus: c.status,
    toStatus: SettlementCaseStatus.CANCELLED,
    metadata: { reason, accountRestored: c.priorIsActive },
  })
  await notifyStaff(tx, c, params.actor.id, 'cancelled', `Settlement case ${c.caseNumber} cancelled`, `The owner cancelled settlement case ${c.caseNumber}.\n\nReason: ${reason}`)
}

// =============================================================================================
// Computation
// =============================================================================================

export interface SettlementBlocker {
  code: string
  message: string
}

export interface SettlementSummary {
  computedOn: string
  eventDate: string
  savings: Array<{
    savingsId: string
    label: string
    status: SavingsStatus
    principal: string
    interest: string
    interestAfterEventDate: string
  }>
  savingsPrincipal: string
  savingsInterest: string
  pendingPlansToCancel: string[]
  wallet: { total: string; held: string; available: string }
  eajo: Array<{
    eajoMemberId: string
    groupName: string
    status: EAjoMemberStatus
    payoutStatus: EAjoPayoutStatus | null
    action: 'CANCEL' | 'REFUND' | 'PAY' | 'BLOCKED'
    held: string
    penalties: string
    refund: string
    outstanding: string
  }>
  eajoRefunds: string
  loans: Array<{
    loanId: string
    status: LoanStatus
    principal: string
    interest: string
    penalties: string
    total: string
    guarantorName: string | null
  }>
  fees: Array<{ feeId: string; feeType: string; outstanding: string }>
  obligationsTotal: string
  guaranteesGiven: Array<{ reservationId: string; borrowerName: string; type: string; amount: string; state: GuaranteeState }>
  fundsTotal: string
  appliedToObligations: string
  netPayable: string
  shortfall: string
  blockers: SettlementBlocker[]
}

/**
 * Reads balances and obligations for the case (no money moves). Before reading, the caller has
 * refreshed lateness and caught up savings accruals to the event date (see `computeSettlement`).
 */
export async function buildSettlementSummary(tx: Tx | Db, c: { id: string; memberId: string; eventDate: Date }, today: string): Promise<SettlementSummary> {
  const memberId = c.memberId
  const eventDate = toLagosDateString(c.eventDate)
  const blockers: SettlementBlocker[] = []

  // --- savings -------------------------------------------------------------------------
  const plans = await tx.savings.findMany({
    where: { userId: memberId, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED, SavingsStatus.PENDING, SavingsStatus.WITHDRAWAL_PENDING] } },
    include: { product: { select: { title: true } } },
    orderBy: { createdAt: 'asc' },
  })
  const savings: SettlementSummary['savings'] = []
  const pendingPlansToCancel: string[] = []
  let savingsPrincipal = ZERO
  let savingsInterest = ZERO
  for (const p of plans) {
    const label = `${p.product?.title ?? 'Savings'} (${p.id.slice(0, 8)})`
    if (p.status === SavingsStatus.PENDING) {
      pendingPlansToCancel.push(p.id)
      continue
    }
    if (p.status === SavingsStatus.WITHDRAWAL_PENDING) {
      blockers.push({
        code: 'SAVINGS_WITHDRAWAL_PENDING',
        message: `Savings plan ${label} has a withdrawal in progress. Cancel it on the plan page first.`,
      })
      continue
    }
    const accruals = await tx.savingsInterestAccrual.findMany({
      where: { reversedAt: null, lot: { savingsId: p.id, voidedAt: null } },
      select: { amount: true, accrualDate: true },
    })
    let interest = ZERO
    let after = ZERO
    for (const a of accruals) {
      // ASSUMPTION A-16 / OQ-33: only accruals posted on or before the event date belong to the member; no pro-rata.
      if (toLagosDateString(a.accrualDate) <= eventDate) interest = interest.plus(a.amount)
      else after = after.plus(a.amount)
    }
    const principal = roundMoney(p.currentBalance)
    savings.push({
      savingsId: p.id,
      label,
      status: p.status,
      principal: money(principal),
      interest: money(interest),
      interestAfterEventDate: money(after),
    })
    savingsPrincipal = savingsPrincipal.plus(principal)
    savingsInterest = savingsInterest.plus(interest)
  }

  // --- wallet ---------------------------------------------------------------------------
  const wallet = await getWalletSummary(memberId, tx as Tx)
  if (wallet.heldBalance.gt(0)) {
    blockers.push({ code: 'WALLET_WITHDRAWAL_OPEN', message: 'A wallet withdrawal is still open. Reject it first.' })
  }

  // --- e-ajo ----------------------------------------------------------------------------
  const participants = await tx.eAjoMember.findMany({
    where: { userId: memberId, status: { in: [EAjoMemberStatus.PENDING, EAjoMemberStatus.APPROVED, EAjoMemberStatus.ACTIVE] } },
    include: { group: { select: { title: true } }, payout: { select: { status: true } }, contributionPeriods: true },
    orderBy: { createdAt: 'asc' },
  })
  const eajo: SettlementSummary['eajo'] = []
  let eajoRefunds = ZERO
  let eajoOwed = ZERO
  for (const em of participants) {
    const groupName = em.group?.title ?? 'E-ajo group'
    const payoutStatus = em.payout?.status ?? null
    let penalties = ZERO
    let outstanding = ZERO
    for (const period of em.contributionPeriods) {
      const o = getEAjoPeriodOutstanding(period)
      penalties = penalties.plus(o.penaltyOutstanding)
      outstanding = outstanding.plus(o.totalOutstanding)
    }
    let action: SettlementSummary['eajo'][number]['action'] = 'BLOCKED'
    let held = ZERO
    let refund = ZERO
    if (em.status === EAjoMemberStatus.PENDING || em.status === EAjoMemberStatus.APPROVED) {
      action = 'CANCEL'
      outstanding = ZERO
    } else if (payoutStatus === EAjoPayoutStatus.PAID) {
      action = 'PAY'
      eajoOwed = eajoOwed.plus(outstanding)
    } else if (payoutStatus && REFUNDABLE_PAYOUT_STATUSES.includes(payoutStatus)) {
      held = Prisma.Decimal.max(0, await getEAjoParticipantLedgerBalance(tx, em.id, LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY))
      if (held.lt(penalties)) {
        blockers.push({
          code: 'EAJO_PENALTIES_EXCEED_CONTRIBUTIONS',
          message: `In ${groupName} the late fees (₦${money(penalties)}) are more than the contributions held (₦${money(held)}). Waive or collect them first.`,
        })
      } else {
        action = 'REFUND'
        refund = held.minus(penalties)
        eajoRefunds = eajoRefunds.plus(refund)
      }
      outstanding = ZERO
    } else {
      blockers.push({
        code: 'EAJO_PAYOUT_IN_PROGRESS',
        message: `The payout in ${groupName} is ${payoutStatus ?? 'not set up'}. Finish or resolve it on the group page first.`,
      })
    }
    eajo.push({
      eajoMemberId: em.id,
      groupName,
      status: em.status,
      payoutStatus,
      action,
      held: money(held),
      penalties: money(penalties),
      refund: money(refund),
      outstanding: money(outstanding),
    })
  }

  // --- loans ----------------------------------------------------------------------------
  const loanRows = await tx.loan.findMany({
    where: { userId: memberId, status: { in: [...OWED_LOAN_STATUSES, ...PRE_DISBURSEMENT_LOAN_STATUSES] } },
    include: {
      instalments: true,
      guaranteeReservations: {
        where: { state: { in: ACTIVE_GUARANTEE_STATES } },
        include: { guarantor: { select: { name: true } } },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
  const loans: SettlementSummary['loans'] = []
  let loansOwed = ZERO
  for (const l of loanRows) {
    if (PRE_DISBURSEMENT_LOAN_STATUSES.includes(l.status)) {
      blockers.push({
        code: 'LOAN_APPLICATION_OPEN',
        message: `Loan application ${l.id.slice(0, 8)} is ${l.status.toLowerCase()}. Reject or cancel it on the loan page first.`,
      })
      continue
    }
    let principal = ZERO
    let interest = ZERO
    let penalty = ZERO
    for (const i of l.instalments) {
      // ASSUMPTION OQ-32: the whole remaining schedule (incl. future interest) is owed; nothing waived automatically.
      const o = getLoanInstalmentOutstanding(i)
      principal = principal.plus(o.principalOutstanding)
      interest = interest.plus(o.interestOutstanding)
      penalty = penalty.plus(o.penaltyOutstanding)
    }
    const total = principal.plus(interest).plus(penalty)
    loansOwed = loansOwed.plus(total)
    loans.push({
      loanId: l.id,
      status: l.status,
      principal: money(principal),
      interest: money(interest),
      penalties: money(penalty),
      total: money(total),
      guarantorName: l.guaranteeReservations[0]?.guarantor?.name ?? null,
    })
  }

  // --- fees -----------------------------------------------------------------------------
  const feeRows = await tx.feeAssessment.findMany({ where: { memberId, status: FeeStatus.PENDING } })
  const fees: SettlementSummary['fees'] = []
  let feesOwed = ZERO
  for (const f of feeRows) {
    const { outstanding } = await getFeeOutstanding(tx as Tx, f.id)
    if (outstanding.lte(0)) continue
    fees.push({ feeId: f.id, feeType: f.feeType, outstanding: money(outstanding) })
    feesOwed = feesOwed.plus(outstanding)
  }

  // --- other blockers -------------------------------------------------------------------
  const inReview = await tx.paymentSubmission.count({ where: { memberId, status: PaymentSubmissionStatus.SUBMITTED } })
  if (inReview > 0) {
    blockers.push({ code: 'RECEIPTS_IN_REVIEW', message: `${inReview} receipt(s) from the member are waiting for review. Confirm or reject them first.` })
  }
  const openPayouts = await tx.disbursement.count({
    where: {
      recipientUserId: memberId,
      status: { in: [DisbursementStatus.REQUESTED, DisbursementStatus.APPROVED] },
      purpose: { not: DisbursementPurpose.MEMBER_SETTLEMENT },
    },
  })
  if (openPayouts > 0) {
    blockers.push({ code: 'PAYOUT_IN_PROGRESS', message: `${openPayouts} payout(s) to the member are requested or approved but not paid. Resolve them first.` })
  }

  // Guarantees the member gives on other members' loans/e-ajo (§2.7): their savings stay reserved.
  const given = await tx.guaranteeReservation.findMany({
    where: { guarantorId: memberId, state: { in: ACTIVE_GUARANTEE_STATES } },
    include: { applicant: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  const guaranteesGiven = given.map((g) => ({
    reservationId: g.id,
    borrowerName: g.applicant?.name ?? 'Member',
    type: g.guaranteeType,
    amount: money(g.state === GuaranteeState.PENDING ? g.requestedAmount : g.reservedAmount),
    state: g.state,
  }))
  if (given.length > 0) {
    blockers.push({
      code: 'GUARANTEES_HELD',
      message: `The member guarantees ${given.length} other loan(s)/e-ajo participation(s). Their savings stay reserved until a replacement guarantor is in place or the obligation is cleared (§2.7).`,
    })
  }

  const fundsTotal = savingsPrincipal.plus(savingsInterest).plus(wallet.availableBalance).plus(eajoRefunds)
  const obligationsTotal = loansOwed.plus(eajoOwed).plus(feesOwed)
  const applied = Prisma.Decimal.min(fundsTotal, obligationsTotal)
  return {
    computedOn: today,
    eventDate,
    savings,
    savingsPrincipal: money(savingsPrincipal),
    savingsInterest: money(savingsInterest),
    pendingPlansToCancel,
    wallet: { total: money(wallet.totalBalance), held: money(wallet.heldBalance), available: money(wallet.availableBalance) },
    eajo,
    eajoRefunds: money(eajoRefunds),
    loans,
    fees,
    obligationsTotal: money(obligationsTotal),
    guaranteesGiven,
    fundsTotal: money(fundsTotal),
    appliedToObligations: money(applied),
    netPayable: money(fundsTotal.minus(applied)),
    shortfall: money(obligationsTotal.minus(applied)),
    blockers,
  }
}

/** Figures the OWNER approves; execution refuses when any of them changed. */
function fingerprint(s: SettlementSummary): string {
  return JSON.stringify({
    savings: s.savings.map((x) => [x.savingsId, x.principal, x.interest]),
    wallet: s.wallet.available,
    eajo: s.eajo.map((x) => [x.eajoMemberId, x.action, x.refund, x.outstanding]),
    loans: s.loans.map((x) => [x.loanId, x.total]),
    fees: s.fees.map((x) => [x.feeId, x.outstanding]),
    net: s.netPayable,
  })
}

/** Brings savings up to the event date: matures plans due by then and posts missing accruals. */
async function catchUpSavingsToEventDate(tx: Tx, memberId: string, eventDate: string, today: string, actorId: string) {
  const asOf = eventDate < today ? eventDate : today
  const plans = await tx.savings.findMany({
    where: { userId: memberId, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED] } },
    select: { id: true, status: true, maturityDate: true },
  })
  for (const p of plans) {
    if (p.status === SavingsStatus.ACTIVE && p.maturityDate && !isBefore(asOf, p.maturityDate)) {
      await matureSavingsPlan(tx, p.id, asOf, actorId)
    }
    await accrueSavingsPlanInterest(tx, p.id, asOf, actorId)
  }
}

export async function computeSettlement(tx: Tx, params: { actor: StaffActor; caseId: string; today?: string }) {
  assertCanManageSettlements(params.actor)
  const today = params.today ?? lagosToday()
  const c = await lockCase(tx, params.caseId)
  if (!COMPUTABLE.includes(c.status)) {
    throw err('INVALID_STATE', 'The figures can only be computed before they are approved.')
  }
  await refreshMemberLateness(tx, c.memberId, params.actor.id, today)
  await catchUpSavingsToEventDate(tx, c.memberId, toLagosDateString(c.eventDate), today, params.actor.id)
  const summary = await buildSettlementSummary(tx, c, today)

  await transition(tx.memberSettlementCase, c.id, c.status, {
    status: SettlementCaseStatus.COMPUTED,
    computedAt: new Date(),
    computedById: params.actor.id,
    summary: summary as unknown as Prisma.InputJsonValue,
  })
  await audit(tx, c, params.actor, 'COMPUTED', {
    fromStatus: c.status,
    toStatus: SettlementCaseStatus.COMPUTED,
    metadata: {
      fundsTotal: summary.fundsTotal,
      obligationsTotal: summary.obligationsTotal,
      netPayable: summary.netPayable,
      shortfall: summary.shortfall,
      blockers: summary.blockers.map((b) => b.code),
    },
  })
  if (summary.blockers.length === 0) {
    await notifyStaff(
      tx,
      c,
      params.actor.id,
      `computed:${Date.now()}`,
      `Settlement ${c.caseNumber} ready for approval`,
      `The settlement figures for case ${c.caseNumber} were computed: net payable ₦${summary.netPayable}, obligations ₦${summary.obligationsTotal}. The owner must approve them.`,
    )
  }
  return summary
}

// =============================================================================================
// Approval and collection (OWNER)
// =============================================================================================

export interface ApproveSettlementResult {
  netAmount: Prisma.Decimal
  appliedToObligations: Prisma.Decimal
  journalEntryIds: string[]
  walletPaymentId: string | null
}

/**
 * OWNER approves the computed figures and the money moves, all in this transaction:
 * 1. savings → wallet (Dr principal + interest payable to the event date / Cr wallet); interest
 *    accrued after the event date is reversed; PENDING plans (no money) are cancelled;
 * 2. e-ajo participations are cancelled (contributions held, less late fees, → wallet; OQ-18);
 * 3. the wallet pays loans, e-ajo advances and fees (one WALLET payment, normal allocation);
 * 4. the rest of the wallet → MEMBER_SETTLEMENT_PAYABLE (the net amount for the payees).
 */
export async function approveSettlement(
  tx: Tx,
  params: { actor: StaffActor; caseId: string; expectedNet: DecimalValue; today?: string },
): Promise<ApproveSettlementResult> {
  assertOwner(params.actor, 'Approving the settlement figures')
  const today = params.today ?? lagosToday()
  const c = await lockCase(tx, params.caseId)
  if (c.status !== SettlementCaseStatus.COMPUTED || !c.summary) {
    throw err('INVALID_STATE', 'Compute the settlement figures before approving them.')
  }
  const stored = c.summary as unknown as SettlementSummary
  const eventDate = toLagosDateString(c.eventDate)

  await refreshMemberLateness(tx, c.memberId, params.actor.id, today)
  await catchUpSavingsToEventDate(tx, c.memberId, eventDate, today, params.actor.id)
  const fresh = await buildSettlementSummary(tx, c, today)
  if (fresh.blockers.length > 0) {
    throw err('SETTLEMENT_BLOCKED', `Resolve these first: ${fresh.blockers.map((b) => b.message).join(' ')}`)
  }
  if (fingerprint(fresh) !== fingerprint(stored) || !roundMoney(params.expectedNet).equals(roundMoney(fresh.netPayable))) {
    throw err('STALE_SUMMARY', 'The balances changed since the figures were computed. Compute them again and review the new figures.')
  }

  const journalEntryIds: string[] = []
  const reason = `Settlement case ${c.caseNumber}`
  const actorRef = { id: params.actor.id, role: params.actor.role }

  // 1. savings
  for (const planId of fresh.pendingPlansToCancel) {
    await transition(tx.savings, planId, SavingsStatus.PENDING, { status: SavingsStatus.CANCELLED })
  }
  for (const s of fresh.savings) {
    const late = await tx.savingsInterestAccrual.findMany({
      where: { reversedAt: null, accrualDate: { gt: parseDateOnly(eventDate) }, lot: { savingsId: s.savingsId } },
    })
    for (const a of late) {
      if (a.journalEntryId) {
        await reverseJournalEntry(tx, {
          originalJournalEntryId: a.journalEntryId,
          idempotencyKey: `savings-accrual-reversal:${a.id}`,
          reason: 'SETTLEMENT_EVENT_DATE',
          postedById: params.actor.id,
          effectiveDate: parseDateOnly(today),
        })
      }
      await tx.savingsInterestAccrual.update({
        where: { id: a.id },
        data: { reversedAt: new Date(), reversalReason: 'SETTLEMENT_EVENT_DATE' },
      })
    }
    const principal = toDecimal(s.principal)
    const interest = toDecimal(s.interest)
    const total = principal.plus(interest)
    if (total.gt(0)) {
      const lines = [
        ...(principal.gt(0)
          ? [{ accountType: LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY, debit: principal, credit: 0, memberId: c.memberId, accountRefType: 'SAVINGS', accountRefId: s.savingsId }]
          : []),
        ...(interest.gt(0)
          ? [{ accountType: LedgerAccountType.SAVINGS_INTEREST_PAYABLE, debit: interest, credit: 0, memberId: c.memberId, accountRefType: 'SAVINGS', accountRefId: s.savingsId }]
          : []),
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, debit: 0, credit: total, memberId: c.memberId, accountRefType: 'WALLET', accountRefId: c.memberId },
      ]
      const entry = await postJournalEntry(tx, {
        sourceType: 'SETTLEMENT',
        sourceId: c.id,
        idempotencyKey: `settlement-savings:${c.id}:${s.savingsId}`,
        description: `${reason}: savings plan closed (principal and interest to ${eventDate})`,
        effectiveDate: parseDateOnly(today),
        postedById: params.actor.id,
        reason,
        lines,
      })
      journalEntryIds.push(entry.id)
    }
    await transition(tx.savings, s.savingsId, s.status, {
      status: SavingsStatus.WITHDRAWN,
      withdrawalKind: SavingsWithdrawalKind.SETTLEMENT,
      withdrawalRequestedAt: new Date(),
      withdrawalPrincipal: principal,
      withdrawalInterest: interest,
      withdrawnAt: new Date(),
      currentBalance: 0,
    })
  }

  // 2. e-ajo participations end
  for (const e of fresh.eajo) {
    if (e.action === 'CANCEL' || e.action === 'REFUND') {
      await cancelEAjoParticipant(tx, { eajoMemberId: e.eajoMemberId, actor: actorRef, reason, deductPenalties: true })
    }
  }

  // 3. the wallet pays the obligations
  const targets: WalletTargetInput[] = [
    ...fresh.loans.filter((l) => toDecimal(l.total).gt(0)).map((l) => ({ targetType: 'LOAN' as const, targetId: l.loanId })),
    ...fresh.eajo.filter((e) => e.action === 'PAY' && toDecimal(e.outstanding).gt(0)).map((e) => ({ targetType: 'EAJO' as const, targetId: e.eajoMemberId })),
    ...fresh.fees.map((f) => ({ targetType: 'FEE' as const, targetId: f.feeId })),
  ]
  let walletPaymentId: string | null = null
  let applied = ZERO
  const before = await getWalletSummary(c.memberId, tx)
  if (targets.length > 0 && before.availableBalance.gt(0)) {
    const res = await applyWalletInTx(tx, {
      memberId: c.memberId,
      mode: 'MEMBER',
      targets,
      asOf: today,
      actorId: params.actor.id,
      idempotencyKey: `settlement-apply:${c.id}`,
    })
    walletPaymentId = res.payment?.id ?? null
    applied = roundMoney(res.appliedAmount)
  }

  // 4. the rest becomes the settlement payable
  const after = await getWalletSummary(c.memberId, tx)
  const net = roundMoney(after.availableBalance)
  if (!net.equals(roundMoney(fresh.netPayable)) || !applied.equals(roundMoney(fresh.appliedToObligations))) {
    throw err(
      'SETTLEMENT_MISMATCH',
      `The collection gave a different result (net ₦${net.toFixed(2)}, applied ₦${applied.toFixed(2)}) from the computed figures. Nothing was changed; compute again.`,
    )
  }
  let payableJournalEntryId: string | null = null
  if (net.gt(0)) {
    const entry = await postJournalEntry(tx, {
      sourceType: 'SETTLEMENT',
      sourceId: c.id,
      idempotencyKey: `settlement-payable:${c.id}`,
      description: `${reason}: net amount payable to the payees`,
      effectiveDate: parseDateOnly(today),
      postedById: params.actor.id,
      reason,
      lines: [
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, debit: net, credit: 0, memberId: c.memberId, accountRefType: 'WALLET', accountRefId: c.memberId },
        { accountType: LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, debit: 0, credit: net, memberId: c.memberId, accountRefType: 'SETTLEMENT_CASE', accountRefId: c.id },
      ],
    })
    payableJournalEntryId = entry.id
    journalEntryIds.push(entry.id)
  }

  await transition(tx.memberSettlementCase, c.id, SettlementCaseStatus.COMPUTED, {
    status: SettlementCaseStatus.APPROVED,
    approvedAt: new Date(),
    approvedById: params.actor.id,
    netAmount: net,
    payableJournalEntryId,
  })
  await audit(tx, c, params.actor, 'APPROVED', {
    fromStatus: SettlementCaseStatus.COMPUTED,
    toStatus: SettlementCaseStatus.APPROVED,
    metadata: {
      netAmount: net.toFixed(2),
      appliedToObligations: applied.toFixed(2),
      shortfall: fresh.shortfall,
      walletPaymentId,
      journalEntryIds,
    },
  })
  await notifyStaff(
    tx,
    c,
    params.actor.id,
    'approved',
    `Settlement ${c.caseNumber} approved`,
    net.gt(0)
      ? `The owner approved settlement ${c.caseNumber}. ₦${net.toFixed(2)} is payable: add the payees and record the payouts.`
      : `The owner approved settlement ${c.caseNumber}. Nothing is payable to the next of kin${toDecimal(fresh.shortfall).gt(0) ? `; ₦${fresh.shortfall} of obligations remain` : ''}.`,
  )
  return { netAmount: net, appliedToObligations: applied, journalEntryIds, walletPaymentId }
}

// =============================================================================================
// Contact log and documents
// =============================================================================================

export async function addContactLog(
  tx: Tx,
  params: {
    actor: StaffActor
    caseId: string
    contactedOn: string
    method: SettlementContactMethod
    contactPerson: string
    relationship?: Relationship | null
    nextOfKinId?: string | null
    summary: string
    today?: string
  },
) {
  assertCanManageSettlements(params.actor)
  const today = params.today ?? lagosToday()
  const contactedOn = parseDay(params.contactedOn, 'contactedOn', today, 'The contact date')
  if (!Object.values(SettlementContactMethod).includes(params.method)) {
    throw err('VALIDATION_ERROR', 'Choose how the contact was made.', 400, { method: ['Choose a method'] })
  }
  if (params.relationship && !Object.values(Relationship).includes(params.relationship)) {
    throw err('VALIDATION_ERROR', 'Choose a relationship.', 400, { relationship: ['Invalid'] })
  }
  const contactPerson = requireText(params.contactPerson, 'contactPerson', 'The person contacted', 2, 200)
  const summary = requireText(params.summary, 'summary', 'A summary', 5)
  const c = await lockCase(tx, params.caseId)
  if (c.status === SettlementCaseStatus.CANCELLED) throw err('INVALID_STATE', 'This case was cancelled.')
  if (params.nextOfKinId) {
    const nok = await tx.nextOfKin.findFirst({ where: { id: params.nextOfKinId, userId: c.memberId }, select: { id: true } })
    if (!nok) throw err('VALIDATION_ERROR', "That next of kin is not on this member's record.", 400, { nextOfKinId: ['Invalid'] })
  }
  const log = await tx.settlementContactLog.create({
    data: {
      settlementCaseId: c.id,
      contactedOn: parseDateOnly(contactedOn),
      method: params.method,
      contactPerson,
      relationship: params.relationship ?? null,
      nextOfKinId: params.nextOfKinId ?? null,
      summary,
      staffUserId: params.actor.id,
    },
  })
  await audit(tx, c, params.actor, 'CONTACT_LOGGED', {
    action: AuditAction.SETTLEMENT_NOK_CONTACT_LOGGED,
    metadata: { contactLogId: log.id, contactedOn, method: params.method, linkedToNextOfKin: Boolean(params.nextOfKinId) },
  })
  return log
}

/** Claims a freshly uploaded file of the actor and makes it a private settlement document. */
async function claimSettlementFile(tx: Tx, fileId: string, actorId: string, field: string) {
  const file = await tx.storedFile.findUnique({ where: { id: fileId } })
  if (!file || file.uploadedById !== actorId || file.associatedId) {
    throw err('EVIDENCE_INVALID', 'The file was not found. Upload it again.', 422, { [field]: ['Upload the file again'] })
  }
  return file
}

export async function addSettlementDocument(
  tx: Tx,
  params: { actor: StaffActor; caseId: string; fileId: string; kind: SettlementDocumentKind; description?: string | null },
) {
  assertCanManageSettlements(params.actor)
  if (!Object.values(SettlementDocumentKind).includes(params.kind) || params.kind === SettlementDocumentKind.PAYOUT_EVIDENCE) {
    throw err('VALIDATION_ERROR', 'Choose the type of document.', 400, { kind: ['Choose a type'] })
  }
  const c = await lockCase(tx, params.caseId)
  if (c.status === SettlementCaseStatus.CANCELLED) throw err('INVALID_STATE', 'This case was cancelled.')
  const file = await claimSettlementFile(tx, params.fileId, params.actor.id, 'fileId')
  const doc = await tx.settlementDocument.create({
    data: {
      settlementCaseId: c.id,
      fileId: file.id,
      kind: params.kind,
      description: params.description?.trim() || null,
      uploadedById: params.actor.id,
    },
  })
  // Private: readable only through the settlement permission check (authorizeAndResolveStoredFile).
  await tx.storedFile.update({
    where: { id: file.id },
    data: { associatedType: 'SettlementDocument', associatedId: doc.id, ownerUserId: null },
  })
  await audit(tx, c, params.actor, 'DOCUMENT_ADDED', { metadata: { documentId: doc.id, kind: params.kind } })
  return doc
}

// =============================================================================================
// Payees and payouts
// =============================================================================================

export interface AddPayeeParams {
  actor: StaffActor
  caseId: string
  name: string
  relationship: Relationship
  nextOfKinId?: string | null
  bankCode: string
  accountNumber: string
  percentage: DecimalValue
}

/**
 * Adds a payee. The account is resolved with the bank provider and must be in the payee's name
 * (same name check as members' own accounts, P3-02); the resolved account name is stored.
 */
export async function addSettlementPayee(params: AddPayeeParams, deps: { db?: Db; bank?: IBankProvider } = {}) {
  assertCanManageSettlements(params.actor)
  const db = deps.db ?? prisma
  const bank = deps.bank ?? bankProvider
  const name = requireText(params.name, 'name', 'The payee name', 2, 200)
  if (!Object.values(Relationship).includes(params.relationship)) {
    throw err('VALIDATION_ERROR', 'Choose the relationship.', 400, { relationship: ['Choose a relationship'] })
  }
  const accountNumber = (params.accountNumber ?? '').trim()
  if (!/^\d{10}$/.test(accountNumber)) {
    throw err('VALIDATION_ERROR', 'Enter a 10-digit account number.', 400, { accountNumber: ['Enter 10 digits'] })
  }
  const bankCode = (params.bankCode ?? '').trim()
  let percentage: Prisma.Decimal
  try {
    percentage = roundMoney(params.percentage)
  } catch {
    throw err('VALIDATION_ERROR', 'Enter the share as a percentage.', 400, { percentage: ['Enter a number'] })
  }
  if (percentage.lte(0) || percentage.gt(100)) {
    throw err('VALIDATION_ERROR', 'The share must be more than 0% and at most 100%.', 400, { percentage: ['Between 0 and 100'] })
  }

  const banks = await bank.listBanks()
  const bankRow = banks.find((b) => b.code === bankCode)
  if (!bankRow) throw err('VALIDATION_ERROR', 'Choose a valid bank.', 400, { bankCode: ['Choose a bank'] })
  let resolved
  try {
    resolved = await bank.resolveAccount(bankCode, accountNumber)
  } catch {
    throw err('BANK_ACCOUNT_UNRESOLVED', 'The bank could not confirm this account number.', 422, { accountNumber: ['Not found at this bank'] })
  }
  const match = checkNameSimilarity(name, resolved.accountName)
  if (!match.isMatch) {
    throw err(
      'ACCOUNT_NAME_MISMATCH',
      `The account is in the name "${resolved.accountName}", which does not match the payee. Use the payee's legal name or their own account.`,
      422,
      { accountNumber: ['Account name does not match'] },
    )
  }

  return db.$transaction(async (tx) => {
    const c = await lockCase(tx, params.caseId)
    if (!PAYEE_EDITABLE.includes(c.status)) throw err('INVALID_STATE', 'Payees can no longer be changed for this case.')
    if (params.nextOfKinId) {
      const nok = await tx.nextOfKin.findFirst({ where: { id: params.nextOfKinId, userId: c.memberId }, select: { id: true } })
      if (!nok) throw err('VALIDATION_ERROR', "That next of kin is not on this member's record.", 400, { nextOfKinId: ['Invalid'] })
    }
    const payee = await tx.settlementPayee.create({
      data: {
        settlementCaseId: c.id,
        name,
        relationship: params.relationship,
        nextOfKinId: params.nextOfKinId ?? null,
        bankName: resolved.bankName ?? bankRow.name,
        bankCode,
        accountNumber,
        accountName: resolved.accountName,
        isVerified: true,
        verifiedAt: new Date(),
        percentage,
        createdById: params.actor.id,
      },
    })
    await audit(tx, c, params.actor, 'PAYEE_ADDED', {
      metadata: {
        payeeId: payee.id,
        relationship: params.relationship,
        percentage: percentage.toFixed(2),
        account: maskAccountNumber(accountNumber),
      },
    })
    return payee
  }, SETTLEMENT_TX_OPTIONS)
}

export async function removeSettlementPayee(tx: Tx, params: { actor: StaffActor; payeeId: string; reason: string }) {
  assertCanManageSettlements(params.actor)
  const reason = requireText(params.reason, 'reason', 'A reason')
  const preview = await tx.settlementPayee.findUnique({ where: { id: params.payeeId }, select: { settlementCaseId: true } })
  if (!preview) throw err('NOT_FOUND', 'Payee not found.', 404)
  const c = await lockCase(tx, preview.settlementCaseId)
  if (!PAYEE_EDITABLE.includes(c.status)) throw err('INVALID_STATE', 'Payees can no longer be changed for this case.')
  await transition(tx.settlementPayee, params.payeeId, SettlementPayeeStatus.PENDING, {
    status: SettlementPayeeStatus.REMOVED,
    removedAt: new Date(),
    removedById: params.actor.id,
    removeReason: reason,
  })
  await audit(tx, c, params.actor, 'PAYEE_REMOVED', { metadata: { payeeId: params.payeeId, reason } })
}

/**
 * Starts the payouts (APPROVED → PAYING): the active payees' percentages must total exactly 100%
 * and every account must be verified. Each payee gets a MEMBER_SETTLEMENT disbursement for
 * net × percentage (the rounding difference goes to the last payee).
 */
export async function startSettlementPayouts(tx: Tx, params: { actor: StaffActor; caseId: string; today?: string }) {
  assertCanManageSettlements(params.actor)
  const today = params.today ?? lagosToday()
  const c = await lockCase(tx, params.caseId)
  if (c.status !== SettlementCaseStatus.APPROVED) throw err('INVALID_STATE', 'Payouts start after the owner approves the figures.')
  const net = roundMoney(c.netAmount ?? 0)
  if (net.lte(0)) throw err('NOTHING_PAYABLE', 'Nothing is payable for this case. Close it when the obligations are cleared.')
  const payees = await tx.settlementPayee.findMany({
    where: { settlementCaseId: c.id, status: SettlementPayeeStatus.PENDING },
    orderBy: { createdAt: 'asc' },
  })
  const check = validatePayeePercentages(payees.map((p) => p.percentage))
  if (!check.ok) throw err('PAYEE_PERCENTAGES_INVALID', check.message, 422)
  if (payees.some((p) => !p.isVerified)) throw err('PAYEE_NOT_VERIFIED', 'Every payee account must be verified.', 422)

  const amounts = splitSettlementAmount(net, payees.map((p) => p.percentage))
  await lockSequence(tx, 'DSB')
  for (let i = 0; i < payees.length; i++) {
    const p = payees[i]
    const last = await tx.disbursement.findFirst({ orderBy: { disbursementNumber: 'desc' }, select: { disbursementNumber: true } })
    const d = await tx.disbursement.create({
      data: {
        disbursementNumber: formatSequentialNumber('DSB', nextSequenceAfter(last?.disbursementNumber)),
        recipientUserId: c.memberId,
        purpose: DisbursementPurpose.MEMBER_SETTLEMENT,
        amount: amounts[i],
        // ASSUMPTION OQ-35: settlement payouts carry no member BankAccount; the payee snapshot is the account.
        bankAccountId: null, // paid to the payee's account snapshot on SettlementPayee
        valueDate: parseDateOnly(today),
        status: DisbursementStatus.APPROVED,
        requestedById: params.actor.id,
        approvedById: c.approvedById,
        idempotencyKey: `settlement-payout:${p.id}`,
      },
    })
    await tx.settlementPayee.update({ where: { id: p.id }, data: { amount: amounts[i], disbursementId: d.id } })
  }
  await transition(tx.memberSettlementCase, c.id, SettlementCaseStatus.APPROVED, {
    status: SettlementCaseStatus.PAYING,
    payingAt: new Date(),
  })
  await audit(tx, c, params.actor, 'PAYOUTS_STARTED', {
    fromStatus: SettlementCaseStatus.APPROVED,
    toStatus: SettlementCaseStatus.PAYING,
    metadata: { payees: payees.map((p, i) => ({ payeeId: p.id, percentage: p.percentage.toFixed(2), amount: amounts[i].toFixed(2) })) },
  })
}

export interface RecordPayeePaidParams {
  actor: StaffActor
  payeeId: string
  valueDate: string
  bankReference: string
  evidenceFileId: string
  today?: string
}

/**
 * Records a payee's transfer with evidence, value date and bank reference: Dr
 * MEMBER_SETTLEMENT_PAYABLE / Cr COOPERATIVE_CASH, posted once. The recorder must differ from the
 * owner who approved the figures unless no second eligible staff member exists (A-19).
 */
export async function recordSettlementPayeePaid(tx: Tx, params: RecordPayeePaidParams) {
  assertCanManageSettlements(params.actor)
  const today = params.today ?? lagosToday()
  const bankReference = requireText(params.bankReference, 'bankReference', 'The bank reference', 3, 100)
  if (!params.evidenceFileId) throw err('EVIDENCE_REQUIRED', 'Upload the transfer evidence.', 422, { evidence: ['Required'] })
  const valueDate = parseDay(params.valueDate, 'valueDate', today, 'The payment date')

  const preview = await tx.settlementPayee.findUnique({ where: { id: params.payeeId }, select: { settlementCaseId: true } })
  if (!preview) throw err('NOT_FOUND', 'Payee not found.', 404)
  const c = await lockCase(tx, preview.settlementCaseId)
  const payee = await tx.settlementPayee.findUniqueOrThrow({ where: { id: params.payeeId }, include: { disbursement: true } })
  if (payee.status === SettlementPayeeStatus.PAID) throw err('STALE_STATE', 'This payee was already paid.')
  if (c.status !== SettlementCaseStatus.PAYING || !payee.disbursement || payee.status !== SettlementPayeeStatus.PENDING) {
    throw err('INVALID_STATE', 'Start the payouts before recording a payment.')
  }
  if (c.approvedAt && valueDate < toLagosDateString(c.approvedAt)) {
    throw err('INVALID_DATE', 'The payment date cannot be before the figures were approved.', 400, { valueDate: ['Too early'] })
  }
  const dual = await enforceDualControl(
    { actor: params.actor, previousActorId: c.approvedById, requiredPermission: AdminPermission.SETTLEMENTS_MANAGE },
    tx as unknown as Db,
  )
  const file = await claimSettlementFile(tx, params.evidenceFileId, params.actor.id, 'evidence')
  const d = payee.disbursement
  const amount = roundMoney(d.amount)

  const entry = await postJournalEntry(tx, {
    sourceType: 'DISBURSEMENT',
    sourceId: d.id,
    idempotencyKey: `settlement-payout:${payee.id}`,
    description: `Settlement ${c.caseNumber}: paid to ${payee.name} (${d.disbursementNumber})`,
    effectiveDate: parseDateOnly(valueDate),
    postedById: params.actor.id,
    lines: [
      { accountType: LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, debit: amount, credit: 0, memberId: c.memberId, accountRefType: 'SETTLEMENT_CASE', accountRefId: c.id },
      { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 0, credit: amount },
    ],
  })
  await transition(tx.disbursement, d.id, DisbursementStatus.APPROVED, {
    status: DisbursementStatus.PAID,
    disbursedById: params.actor.id,
    disbursedAt: new Date(),
    bankReference,
    valueDate: parseDateOnly(valueDate),
    journalEntryId: entry.id,
  })
  await transition(tx.settlementPayee, payee.id, SettlementPayeeStatus.PENDING, { status: SettlementPayeeStatus.PAID })
  const doc = await tx.settlementDocument.create({
    data: {
      settlementCaseId: c.id,
      fileId: file.id,
      kind: SettlementDocumentKind.PAYOUT_EVIDENCE,
      description: `Transfer to ${payee.name} (${d.disbursementNumber})`,
      uploadedById: params.actor.id,
    },
  })
  await tx.storedFile.update({
    where: { id: file.id },
    data: { associatedType: 'SettlementDocument', associatedId: doc.id, ownerUserId: null },
  })
  await audit(tx, c, params.actor, 'PAYEE_PAID', {
    isSingleOperator: dual.singleOperator,
    metadata: {
      payeeId: payee.id,
      disbursementId: d.id,
      amount: amount.toFixed(2),
      valueDate,
      bankReference,
      account: maskAccountNumber(payee.accountNumber),
      journalEntryId: entry.id,
    },
  })
  return { disbursementId: d.id, journalEntryId: entry.id, singleOperator: dual.singleOperator }
}

// =============================================================================================
// Closing
// =============================================================================================

/** What still stops the case from closing (empty = can close). */
export async function getClosingBlockers(tx: Tx | Db, c: { id: string; memberId: string; status: SettlementCaseStatus; netAmount: Prisma.Decimal | null }) {
  const blockers: SettlementBlocker[] = []
  if (c.status !== SettlementCaseStatus.APPROVED && c.status !== SettlementCaseStatus.PAYING) {
    blockers.push({ code: 'NOT_APPROVED', message: 'The owner has not approved the figures yet.' })
    return blockers
  }
  const net = roundMoney(c.netAmount ?? 0)
  if (net.gt(0) && c.status === SettlementCaseStatus.APPROVED) {
    blockers.push({ code: 'PAYOUTS_NOT_STARTED', message: `₦${net.toFixed(2)} is payable: add the payees and start the payouts.` })
  }
  const unpaid = await tx.settlementPayee.count({ where: { settlementCaseId: c.id, status: SettlementPayeeStatus.PENDING, disbursementId: { not: null } } })
  if (unpaid > 0) blockers.push({ code: 'PAYEES_UNPAID', message: `${unpaid} payee(s) are not paid yet.` })
  const payable = await tx.journalLine.aggregate({
    where: { accountType: LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, accountRefId: c.id },
    _sum: { debit: true, credit: true },
  })
  const payableBalance = roundMoney((payable._sum.credit ?? ZERO).minus(payable._sum.debit ?? ZERO))
  if (!payableBalance.isZero()) blockers.push({ code: 'PAYABLE_NOT_CLEARED', message: `₦${payableBalance.toFixed(2)} of the settlement payable is not paid out.` })

  // Obligations: loans and e-ajo advances still owed, fees unpaid.
  const loans = await tx.loan.findMany({
    where: { userId: c.memberId, status: { in: OWED_LOAN_STATUSES } },
    include: { instalments: true },
  })
  const owedLoans = loans.filter((l) => l.instalments.some((i) => getLoanInstalmentOutstanding(i).totalOutstanding.gt(0)))
  if (owedLoans.length > 0) {
    blockers.push({
      code: 'LOANS_OUTSTANDING',
      message: `${owedLoans.length} loan(s) are still owed. They are recovered through recovery cases (guarantor stage only with the owner) or written off by the owner.`,
    })
  }
  const eajo = await tx.eAjoMember.findMany({ where: { userId: c.memberId, status: EAjoMemberStatus.ACTIVE }, include: { contributionPeriods: true } })
  if (eajo.some((e) => e.contributionPeriods.some((p) => getEAjoPeriodOutstanding(p).totalOutstanding.gt(0)))) {
    blockers.push({ code: 'EAJO_OUTSTANDING', message: 'E-ajo contributions are still owed after the payout.' })
  }
  const fees = await tx.feeAssessment.count({ where: { memberId: c.memberId, status: FeeStatus.PENDING } })
  if (fees > 0) blockers.push({ code: 'FEES_OUTSTANDING', message: `${fees} fee(s) are unpaid.` })
  const given = await tx.guaranteeReservation.count({ where: { guarantorId: c.memberId, state: { in: ACTIVE_GUARANTEE_STATES } } })
  if (given > 0) blockers.push({ code: 'GUARANTEES_HELD', message: `The member still guarantees ${given} obligation(s) of other members.` })

  // New money after approval (e.g. a late receipt) must not be left behind.
  const wallet = await getWalletSummary(c.memberId, tx as Tx)
  if (!wallet.totalBalance.isZero()) {
    blockers.push({ code: 'WALLET_NOT_EMPTY', message: `The member's wallet holds ₦${wallet.totalBalance.toFixed(2)} that is not part of the settlement.` })
  }
  const openSavings = await tx.savings.count({
    where: { userId: c.memberId, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED, SavingsStatus.WITHDRAWAL_PENDING, SavingsStatus.PENDING] } },
  })
  if (openSavings > 0) blockers.push({ code: 'SAVINGS_OPEN', message: `${openSavings} savings plan(s) are still open.` })
  const inReview = await tx.paymentSubmission.count({ where: { memberId: c.memberId, status: PaymentSubmissionStatus.SUBMITTED } })
  if (inReview > 0) blockers.push({ code: 'RECEIPTS_IN_REVIEW', message: `${inReview} receipt(s) are waiting for review.` })
  return blockers
}

export async function closeSettlementCase(tx: Tx, params: { actor: StaffActor; caseId: string; note?: string | null }) {
  assertCanManageSettlements(params.actor)
  const c = await lockCase(tx, params.caseId)
  const blockers = await getClosingBlockers(tx, c)
  if (blockers.length > 0) {
    throw err('SETTLEMENT_NOT_RESOLVED', `The case cannot close yet: ${blockers.map((b) => b.message).join(' ')}`)
  }
  await transition(tx.memberSettlementCase, c.id, c.status, {
    status: SettlementCaseStatus.CLOSED,
    closedAt: new Date(),
    closedById: params.actor.id,
    closeNote: params.note?.trim() || null,
  })
  await audit(tx, c, params.actor, 'CLOSED', { fromStatus: c.status, toStatus: SettlementCaseStatus.CLOSED })
  await notifyStaff(tx, c, params.actor.id, 'closed', `Settlement case ${c.caseNumber} closed`, `Settlement case ${c.caseNumber} was closed. The account stays deactivated.`)
}

// =============================================================================================
// Reads
// =============================================================================================

export function isSettlementCaseOpen(status: SettlementCaseStatus) {
  return status !== SettlementCaseStatus.CLOSED && status !== SettlementCaseStatus.CANCELLED
}

