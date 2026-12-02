/**
 * Recovery-case obligations (P3-06B, §2.4): loads the balance of the loan instalment or e-ajo
 * contribution period behind a case, and closes open cases whose obligation is settled.
 *
 * Kept free of the lateness/wallet/loan services so `lateness.service.ts` can call
 * `closeSettledRecoveryCases` after every recalculation without an import cycle.
 */
import { Prisma } from '@/generated/prisma/client'
import {
  AllocationTargetType,
  EAjoMemberStatus,
  EAjoPayoutStatus,
  GuaranteeState,
  GuaranteeType,
  LoanStatus,
  PaymentSubmissionStatus,
  RecoveryActionType,
  RecoveryCaseStatus,
  RecoveryObligationType,
} from '@/generated/prisma/enums'
import { roundMoney } from '@/lib/domain/money'
import {
  RECOVERY_OPEN_STATUSES,
  totalOf,
  type ComponentAmounts,
} from '@/lib/domain/recovery'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'

type Tx = Prisma.TransactionClient

const ZERO = new Prisma.Decimal(0)

/** Loan statuses in which an instalment can still be recovered. */
export const RECOVERABLE_LOAN_STATUSES: readonly LoanStatus[] = [
  LoanStatus.DISBURSED,
  LoanStatus.ACTIVE,
  LoanStatus.OVERDUE,
]

export interface RecoveryObligation {
  obligationType: RecoveryObligationType
  obligationId: string
  borrowerId: string
  loanId: string | null
  eajoMemberId: string | null
  /** Instalment or period number, for display. */
  sequenceNumber: number
  dueDate: Date
  due: ComponentAmounts
  outstanding: Prisma.Decimal
  /** A receipt for this obligation is waiting for staff review (pauses the case, §2.4). */
  inReview: boolean
  inReviewPaidOn: Date[]
  /** The loan or participation can still be recovered (not completed/cancelled). */
  productOpen: boolean
  reservation: { id: string; guarantorId: string; reservedAmount: Prisma.Decimal } | null
  /**
   * Whether the guarantor's reservation may be used for this obligation. E-ajo: only after the
   * participant's payout was paid — before it the cooperative has advanced nothing (OQ-21).
   */
  guarantorStageAllowed: boolean
  guarantorStageNote: string | null
  /** E-ajo: the participant's payout was paid (the advance exists). Loans: always true. */
  payoutPaid: boolean
}

function pos(v: Prisma.Decimal): Prisma.Decimal {
  return roundMoney(Prisma.Decimal.max(ZERO, v))
}

async function pendingSubmissionPaidOn(
  tx: Tx,
  params: { memberId: string; targetType: AllocationTargetType; targetId: string; periodId: string },
): Promise<Date[]> {
  const targets = await tx.submissionTarget.findMany({
    where: {
      targetType: params.targetType,
      targetId: params.targetId,
      OR: [{ targetPeriodId: null }, { targetPeriodId: params.periodId }],
      submission: { memberId: params.memberId, status: PaymentSubmissionStatus.SUBMITTED },
    },
    select: { submission: { select: { paidOn: true } } },
  })
  return targets.map((t) => t.submission.paidOn)
}

/** Loads the current balance of a case's obligation, or null when it does not exist. */
export async function loadRecoveryObligation(
  tx: Tx,
  obligationType: RecoveryObligationType,
  obligationId: string,
): Promise<RecoveryObligation | null> {
  if (obligationType === RecoveryObligationType.LOAN_INSTALMENT) {
    const inst = await tx.loanInstalment.findUnique({
      where: { id: obligationId },
      include: { loan: { select: { id: true, userId: true, status: true } } },
    })
    if (!inst) return null
    const due: ComponentAmounts = {
      penalty: pos(inst.penaltyAssessed.minus(inst.penaltyPaid).minus(inst.penaltyWaived)),
      interest: pos(inst.interestDue.minus(inst.interestPaid).minus(inst.interestWrittenOff)),
      principal: pos(inst.principalDue.minus(inst.principalPaid).minus(inst.principalWrittenOff)),
    }
    const paidOn = await pendingSubmissionPaidOn(tx, {
      memberId: inst.loan.userId,
      targetType: AllocationTargetType.LOAN,
      targetId: inst.loanId,
      periodId: inst.id,
    })
    const reservation = await tx.guaranteeReservation.findFirst({
      where: {
        loanId: inst.loanId,
        guaranteeType: GuaranteeType.LOAN,
        state: { in: [GuaranteeState.CONSENTED, GuaranteeState.AWAITING_RECONSENT] },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, guarantorId: true, reservedAmount: true },
    })
    return {
      obligationType,
      obligationId,
      borrowerId: inst.loan.userId,
      loanId: inst.loanId,
      eajoMemberId: null,
      sequenceNumber: inst.instalmentNumber,
      dueDate: inst.dueDate,
      due,
      outstanding: totalOf(due),
      inReview: paidOn.length > 0,
      inReviewPaidOn: paidOn,
      productOpen: RECOVERABLE_LOAN_STATUSES.includes(inst.loan.status),
      reservation,
      guarantorStageAllowed: Boolean(reservation),
      guarantorStageNote: reservation ? null : 'This loan has no active guarantee reservation.',
      payoutPaid: true,
    }
  }

  const period = await tx.eAjoContributionPeriod.findUnique({
    where: { id: obligationId },
    include: {
      eajoMember: { select: { id: true, userId: true, status: true, payout: { select: { status: true } } } },
    },
  })
  if (!period) return null
  const due: ComponentAmounts = {
    penalty: pos(period.penaltyAssessed.minus(period.penaltyPaid).minus(period.penaltyWaived)),
    interest: ZERO,
    principal: pos(period.contributionDue.minus(period.contributionPaid).minus(period.contributionWrittenOff)),
  }
  const paidOn = await pendingSubmissionPaidOn(tx, {
    memberId: period.eajoMember.userId,
    targetType: AllocationTargetType.EAJO,
    targetId: period.eajoMemberId,
    periodId: period.id,
  })
  const reservation = await tx.guaranteeReservation.findFirst({
    where: {
      eajoMemberId: period.eajoMemberId,
      guaranteeType: GuaranteeType.EAJO,
      state: GuaranteeState.CONSENTED,
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, guarantorId: true, reservedAmount: true },
  })
  const payoutPaid = period.eajoMember.payout?.status === EAjoPayoutStatus.PAID
  return {
    obligationType,
    obligationId,
    borrowerId: period.eajoMember.userId,
    loanId: null,
    eajoMemberId: period.eajoMemberId,
    sequenceNumber: period.periodNumber,
    dueDate: period.dueDate,
    due,
    outstanding: totalOf(due),
    inReview: paidOn.length > 0,
    inReviewPaidOn: paidOn,
    productOpen: period.eajoMember.status === EAjoMemberStatus.ACTIVE,
    reservation,
    // ASSUMPTION OQ-21: the e-ajo guarantor only secures the advance, which exists after the payout.
    guarantorStageAllowed: Boolean(reservation) && payoutPaid,
    guarantorStageNote: !reservation
      ? 'This participation has no active guarantee reservation.'
      : payoutPaid
        ? null
        : 'The guarantor can only be used after this participant has received the payout.',
    payoutPaid,
  }
}

/**
 * Closes every open recovery case of a loan or e-ajo participation whose obligation is now fully
 * settled (automatic `CLOSED_PAID`, §2.4). Idempotent. The caller holds the borrower's lock.
 */
export async function closeSettledRecoveryCases(
  tx: Tx,
  params: { loanId?: string | null; eajoMemberId?: string | null; actorId?: string | null },
): Promise<number> {
  if (!params.loanId && !params.eajoMemberId) return 0
  const cases = await tx.recoveryCase.findMany({
    where: {
      status: { in: [...RECOVERY_OPEN_STATUSES] },
      ...(params.loanId ? { loanId: params.loanId } : { eajoMemberId: params.eajoMemberId }),
    },
  })
  let closed = 0
  for (const c of cases) {
    const obligation = await loadRecoveryObligation(tx, c.obligationType, c.obligationId)
    if (!obligation || obligation.outstanding.gt(0)) continue
    const res = await tx.recoveryCase.updateMany({
      where: { id: c.id, status: c.status },
      data: {
        status: RecoveryCaseStatus.CLOSED_PAID,
        statusBeforeHold: null,
        closedAt: new Date(),
        closedById: params.actorId ?? null,
        closureReason: 'The obligation was paid.',
      },
    })
    if (res.count !== 1) continue
    await tx.recoveryAction.create({
      data: {
        caseId: c.id,
        type: RecoveryActionType.CLOSED_PAID,
        actorId: params.actorId ?? null,
        fromStatus: c.status,
        toStatus: RecoveryCaseStatus.CLOSED_PAID,
      },
    })
    await recordAuditEvent(
      {
        actorId: params.actorId ?? null,
        affectedUserId: c.borrowerId,
        action: AuditAction.RECOVERY_CASE_CLOSED,
        entityType: 'RecoveryCase',
        entityId: c.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { status: c.status },
        afterState: { status: RecoveryCaseStatus.CLOSED_PAID },
        metadata: { obligationType: c.obligationType, obligationId: c.obligationId },
      },
      tx,
    )
    closed++
  }
  return closed
}
