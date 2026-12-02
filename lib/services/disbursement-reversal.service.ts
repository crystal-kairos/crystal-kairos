/**
 * P3-09 — disbursement ("money out") reversals (§2.10 step 7).
 *
 * A paid disbursement that did not reach the member (returned by the bank, wrong account) is never
 * turned into a "refund to unpaid" obligation. It goes through the failed-payout path: the payout
 * journal is reversed and the loan / wallet withdrawal / e-ajo payout returns to the approved state
 * it was in before it was paid, so staff can pay it again (or, for a withdrawal, mark it failed,
 * which releases the hold).
 *
 *   - WALLET_WITHDRAWAL: withdrawal PAID → APPROVED (holds the wallet again), disbursement PAID → APPROVED.
 *   - EAJO_PAYOUT: payout PAID → APPROVED, disbursement PAID → APPROVED; contributions confirmed after
 *     the payout move back from the advance receivable to the contribution liability; a completed
 *     participant is reopened.
 *   - LOAN_DISBURSEMENT: loan → ACCEPTED (approved, awaiting disbursement), schedule removed, every
 *     journal posted on the loan reversed, disbursement → FAILED (the next disbursement is a new
 *     record). Refused once anything was paid, accrued or recovered on the loan.
 *   - SAVINGS_PAYOUT, MEMBER_SETTLEMENT and generic disbursements: refused (OQ-27).
 *
 * Same authority as payment reversals (A-13): `PAYMENTS_REVERSE` + step-up; the OWNER when the
 * money went out more than 30 days ago or the amount is above `reversalOwnerThreshold`.
 */
import { Prisma } from '@/generated/prisma/client'
import {
  DisbursementPurpose,
  DisbursementStatus,
  EAjoPayoutStatus,
  LoanStatus,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { roundMoney } from '@/lib/domain/money'
import { reverseJournalEntry } from '@/lib/services/ledger.service'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { refreshEAjoParticipant } from '@/lib/services/eajo.service'
import {
  checkCapacityAfterChange,
  MIN_REVERSAL_REASON_LENGTH,
  normaliseEAjoParticipantAccounts,
  reopenCompletedEAjoParticipant,
  reversalNeedsOwner,
  snapshotCapacity,
  type CascadeContext,
  type ReversalActor,
  type ReversalNotice,
} from '@/lib/services/reversal.service'

type Tx = Prisma.TransactionClient
type Db = typeof prisma

export interface ReverseDisbursementInput {
  disbursementId: string
  reason: string
  actor: ReversalActor
  today?: string
  now?: Date
}

export interface ReverseDisbursementResult {
  disbursementId: string
  disbursementNumber: string
  purpose: DisbursementPurpose
  isReplay: boolean
  capacityAlertIds: string[]
  notices: ReversalNotice[]
}

const SUPPORTED: DisbursementPurpose[] = [
  DisbursementPurpose.WALLET_WITHDRAWAL,
  DisbursementPurpose.EAJO_PAYOUT,
  DisbursementPurpose.LOAN_DISBURSEMENT,
]

export async function reverseDisbursement(
  input: ReverseDisbursementInput,
  db: Db = prisma,
): Promise<ReverseDisbursementResult> {
  const reason = (input.reason ?? '').trim()
  if (reason.length < MIN_REVERSAL_REASON_LENGTH) {
    throw new AppError('REASON_REQUIRED', 'Give a reason for the reversal (at least 5 characters).', {
      statusCode: 400,
      fieldErrors: { reason: ['Give a reason (at least 5 characters).'] },
    })
  }
  const today = input.today ?? lagosToday()
  const threshold = await getSocietySetting('reversalOwnerThreshold')

  return db.$transaction(async (tx) => {
    const d = await tx.disbursement.findUnique({
      where: { id: input.disbursementId },
      include: { loan: { select: { id: true } }, eajoPayout: { select: { id: true } }, walletWithdrawal: { select: { id: true } } },
    })
    if (!d) throw new AppError('NOT_FOUND', 'Disbursement not found.', { statusCode: 404 })

    const base = { disbursementId: d.id, disbursementNumber: d.disbursementNumber, purpose: d.purpose }
    const alreadyReversed = await tx.auditEvent.findFirst({
      where: { action: AuditAction.DISBURSEMENT_REVERSED, entityType: 'Disbursement', entityId: d.id },
      select: { id: true },
    })
    if (d.status !== DisbursementStatus.PAID) {
      if (alreadyReversed) return { ...base, isReplay: true, capacityAlertIds: [], notices: [] }
      throw new AppError('INVALID_STATE', 'Only a paid disbursement can be reversed.', { statusCode: 409 })
    }
    if (!SUPPORTED.includes(d.purpose) || (d.purpose === DisbursementPurpose.LOAN_DISBURSEMENT && !d.loan)) {
      throw new AppError(
        'DISBURSEMENT_REVERSAL_UNSUPPORTED',
        'This kind of payout cannot be reversed in the app yet. Ask the owner for a manual correction.',
        { statusCode: 409 },
      )
    }

    const authority = reversalNeedsOwner({
      amount: d.amount,
      confirmedAt: d.disbursedAt ?? d.createdAt,
      threshold,
      now: input.now,
    })
    if (authority.needsOwner && input.actor.role !== UserRole.OWNER) {
      throw new AppError(
        'OWNER_APPROVAL_REQUIRED',
        authority.tooOld
          ? 'This payout was made more than 30 days ago. Only the owner can reverse it.'
          : 'Reversals above the owner threshold need the owner.',
        { statusCode: 403 },
      )
    }

    const lockIds = [d.recipientUserId]
    const guarantors = await tx.guaranteeReservation.findMany({
      where: { applicantId: d.recipientUserId },
      select: { guarantorId: true },
    })
    for (const g of guarantors) lockIds.push(g.guarantorId)
    await lockMembers(tx, lockIds)
    const capacityBefore = await snapshotCapacity(tx, lockIds)
    const fresh = await tx.disbursement.findUniqueOrThrow({ where: { id: d.id }, select: { status: true } })
    if (fresh.status !== DisbursementStatus.PAID) return { ...base, isReplay: true, capacityAlertIds: [], notices: [] }

    const ctx: CascadeContext = {
      actorId: input.actor.id,
      reason,
      today,
      touchedMembers: new Set([d.recipientUserId]),
      alertSource: { type: 'DISBURSEMENT_REVERSAL', id: d.id },
      notices: [],
    }

    let message: string
    if (d.purpose === DisbursementPurpose.WALLET_WITHDRAWAL) {
      await reverseWalletWithdrawalPayout(tx, d, ctx)
      message = `The transfer for your wallet withdrawal (${d.disbursementNumber}) did not go through and was reversed. The money is back in your wallet and the withdrawal is waiting to be paid again.`
    } else if (d.purpose === DisbursementPurpose.EAJO_PAYOUT) {
      await reverseEAjoPayout(tx, d, ctx)
      message = `The transfer of your e-ajo payout (${d.disbursementNumber}) did not go through and was reversed. Staff will pay it again.`
    } else {
      await reverseLoanDisbursement(tx, d, ctx)
      message = `The transfer of your loan (${d.disbursementNumber}) did not go through and was reversed. The loan is approved and waiting to be paid out again; no repayment is due until then.`
    }

    await recordAuditEvent(
      {
        actorId: input.actor.id,
        affectedUserId: d.recipientUserId,
        action: AuditAction.DISBURSEMENT_REVERSED,
        entityType: 'Disbursement',
        entityId: d.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: DisbursementStatus.PAID },
        afterState: {
          status: d.purpose === DisbursementPurpose.LOAN_DISBURSEMENT ? DisbursementStatus.FAILED : DisbursementStatus.APPROVED,
        },
        metadata: {
          disbursementNumber: d.disbursementNumber,
          purpose: d.purpose,
          amount: d.amount.toFixed(2),
          bankReference: d.bankReference,
          reason,
        },
      },
      tx,
    )

    const capacityAlertIds = await checkCapacityAfterChange(tx, [...ctx.touchedMembers], ctx, capacityBefore)
    ctx.notices.unshift({
      recipientId: d.recipientUserId,
      subject: `Payout ${d.disbursementNumber} reversed`,
      message,
      memberPath:
        d.purpose === DisbursementPurpose.WALLET_WITHDRAWAL ? 'wallet' : d.purpose === DisbursementPurpose.EAJO_PAYOUT ? 'eajo' : 'loans',
      dedupeKey: `disbursement-reversed:${d.id}`,
    })
    return { ...base, isReplay: false, capacityAlertIds, notices: ctx.notices }
  })
}

async function reverseJournal(tx: Tx, journalEntryId: string | null, disbursementId: string, ctx: CascadeContext, n = 1) {
  if (!journalEntryId) return
  const already = await tx.journalEntry.findFirst({ where: { reversalOfId: journalEntryId }, select: { id: true } })
  if (already) return
  await reverseJournalEntry(tx, {
    originalJournalEntryId: journalEntryId,
    idempotencyKey: n === 1 ? `disbursement-reversal:${disbursementId}` : `disbursement-reversal:${disbursementId}:${n}`,
    reason: ctx.reason,
    postedById: ctx.actorId,
    effectiveDate: parseDateOnly(ctx.today),
  })
}

/** Back to APPROVED: the disbursement can be paid again (records of the failed transfer are in the audit). */
async function disbursementBackToApproved(tx: Tx, disbursementId: string, ctx: CascadeContext) {
  await transition(tx.disbursement, disbursementId, DisbursementStatus.PAID, {
    status: DisbursementStatus.APPROVED,
    disbursedById: null,
    disbursedAt: null,
    bankReference: null,
    journalEntryId: null,
    rejectionReason: `Transfer reversed: ${ctx.reason}`,
  })
}

async function reverseWalletWithdrawalPayout(
  tx: Tx,
  d: { id: string; journalEntryId: string | null; walletWithdrawal: { id: string } | null },
  ctx: CascadeContext,
) {
  const w = d.walletWithdrawal
    ? await tx.walletWithdrawal.findUniqueOrThrow({ where: { id: d.walletWithdrawal.id } })
    : null
  if (!w || w.status !== WalletWithdrawalStatus.PAID) {
    throw new AppError('INVALID_STATE', 'The withdrawal for this payout is not paid.', { statusCode: 409 })
  }
  await reverseJournal(tx, w.journalEntryId ?? d.journalEntryId, d.id, ctx)
  await disbursementBackToApproved(tx, d.id, ctx)
  await transition(tx.walletWithdrawal, w.id, WalletWithdrawalStatus.PAID, {
    status: WalletWithdrawalStatus.APPROVED,
    paidById: null,
    paidAt: null,
    valueDate: null,
    bankReference: null,
    evidenceFileId: null,
    journalEntryId: null,
  })
}

async function reverseEAjoPayout(
  tx: Tx,
  d: { id: string; journalEntryId: string | null; eajoPayout: { id: string } | null },
  ctx: CascadeContext,
) {
  const payout = d.eajoPayout ? await tx.eAjoPayout.findUniqueOrThrow({ where: { id: d.eajoPayout.id } }) : null
  if (!payout || payout.status !== EAjoPayoutStatus.PAID) {
    throw new AppError('INVALID_STATE', 'The e-ajo payout for this disbursement is not paid.', { statusCode: 409 })
  }
  await reverseJournal(tx, payout.journalEntryId ?? d.journalEntryId, d.id, ctx)
  await disbursementBackToApproved(tx, d.id, ctx)
  await transition(tx.eAjoPayout, payout.id, EAjoPayoutStatus.PAID, {
    status: EAjoPayoutStatus.APPROVED,
    disbursedAt: null,
    disbursedById: null,
    disbursementReference: null,
    disbursementEvidenceFileId: null,
    contributionsHeldAtPayout: null,
    journalEntryId: null,
  })
  await reopenCompletedEAjoParticipant(tx, payout.eajoMemberId, ctx)
  await normaliseEAjoParticipantAccounts(tx, payout.eajoMemberId, d.id, ctx)
  await refreshEAjoParticipant(tx, payout.eajoMemberId, { actorId: ctx.actorId, today: ctx.today })
}

async function reverseLoanDisbursement(
  tx: Tx,
  d: { id: string; loan: { id: string } | null },
  ctx: CascadeContext,
) {
  const loanId = d.loan!.id
  const loan = await tx.loan.findUniqueOrThrow({ where: { id: loanId }, include: { instalments: { select: { id: true } } } })
  if (![LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE].includes(loan.status as never)) {
    throw new AppError('INVALID_STATE', `This loan is ${loan.status.toLowerCase()}; its disbursement cannot be reversed.`, {
      statusCode: 409,
    })
  }
  const activeAllocations = await tx.paymentAllocation.count({ where: { targetType: 'LOAN', targetId: loanId, status: 'ACTIVE' } })
  const accruals = await tx.loanPenaltyAccrual.count({ where: { instalment: { loanId } } })
  const cases = await tx.recoveryCase.count({ where: { loanId } })
  if (activeAllocations > 0 || accruals > 0 || cases > 0) {
    throw new AppError(
      'LOAN_HAS_ACTIVITY',
      'Repayments, penalties or recovery exist on this loan. Reverse the repayments first, or ask the owner for a manual correction.',
      { statusCode: 409 },
    )
  }

  // Reverse every entry posted on the loan that still stands (disbursement, interest recognised).
  const lines = await tx.journalLine.findMany({
    where: { accountRefId: loanId, journalEntry: { reversalOfId: null, reversedBy: null } },
    select: { journalEntryId: true, journalEntry: { select: { postedAt: true } } },
  })
  const entries = [...new Map(lines.map((l) => [l.journalEntryId, l.journalEntry.postedAt])).entries()].sort(
    (a, b) => b[1].getTime() - a[1].getTime(),
  )
  for (let i = 0; i < entries.length; i++) await reverseJournal(tx, entries[i][0], d.id, ctx, i + 1)

  await tx.loanInstalment.deleteMany({ where: { loanId } })
  await transition(tx.disbursement, d.id, DisbursementStatus.PAID, {
    status: DisbursementStatus.FAILED,
    rejectionReason: `Transfer reversed: ${ctx.reason}`,
  })
  await transition(tx.loan, loanId, [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE], {
    status: LoanStatus.ACCEPTED,
    disbursementId: null,
    disbursementValueDate: null,
    disbursedAt: null,
    repaymentStartDate: null,
    repaymentEndDate: null,
    outstandingBalance: roundMoney(0),
    totalRepaid: roundMoney(0),
  })
  await recordAuditEvent(
    {
      actorId: ctx.actorId,
      affectedUserId: loan.userId,
      action: AuditAction.LOAN_STATUS_CHANGED,
      entityType: 'Loan',
      entityId: loanId,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: loan.status },
      afterState: { status: LoanStatus.ACCEPTED },
      metadata: { reason: `Disbursement reversed: ${ctx.reason}`, instalmentsRemoved: loan.instalments.length },
    },
    tx,
  )
}
