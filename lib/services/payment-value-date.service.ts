/**
 * P3-07 (OQ-11): correct the value date of an already confirmed receipt payment — the date the
 * money really reached the cooperative's account, when the bank statement shows a different day
 * from the one used at confirmation.
 *
 * Rules:
 * - Only receipt payments (not wallet applications), only while CONFIRMED (not reversed).
 * - A reason is required; the new date cannot be in the future, and a move of more than
 *   `maxBackdateDays` (30) days needs the owner.
 * - The reviewer needs the review permission for every product the receipt paid.
 * - The payment that started a savings plan cannot be corrected in place (its date is the plan's
 *   start and maturity anchor): reverse it and confirm again (P3-09).
 *
 * Effects, in one transaction under the member lock: the payment and its submission take the new
 * date; savings lots move and their interest is reversed and re-posted from the new date; every
 * affected loan, e-ajo participation and savings plan is re-run through the lateness engine, which
 * reverses or accrues penalties and sets or clears forfeitures. The receipt's original journal
 * entry keeps its effective date (amounts and accounts are unchanged); the audit event records
 * the old and new value dates.
 */
import { prisma } from '@/lib/prisma'
import { AllocationStatus, AllocationTargetType, PaymentStatus, UserRole } from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers } from '@/lib/db/concurrency'
import { diffDays, formatDateOnly, isBefore, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { recalculateLatenessInTx } from '@/lib/services/lateness.service'
import { onSavingsPaymentValueDateChanged, savingsPlansStartedByPayment } from '@/lib/services/savings.service'
import { canReviewTargets } from '@/lib/services/payment-review.service'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { enqueuePaymentValueDateChanged } from '@/lib/services/payment-notifications'

export const MIN_VALUE_DATE_REASON_LENGTH = 5

export interface CorrectPaymentValueDateInput {
  paymentId: string
  /** YYYY-MM-DD (Lagos calendar day). */
  newValueDate: string
  reason: string
  actor: Pick<StaffActor, 'id' | 'role' | 'permissions'>
}

export async function correctPaymentValueDate(input: CorrectPaymentValueDateInput, db: typeof prisma = prisma) {
  const reason = (input.reason ?? '').trim()
  if (reason.length < MIN_VALUE_DATE_REASON_LENGTH) {
    throw new AppError('REASON_REQUIRED', 'Say why the value date is being corrected (for example, what the bank statement shows).', {
      statusCode: 400,
      fieldErrors: { reason: ['Required'] },
    })
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.newValueDate)) {
    throw new AppError('INVALID_DATE', 'Enter the value date as a calendar date.', { statusCode: 400 })
  }
  const today = lagosToday()
  if (isBefore(today, input.newValueDate)) {
    throw new AppError('FUTURE_DATE_NOT_ALLOWED', 'The value date cannot be in the future.', { statusCode: 400 })
  }
  const newValueDate = parseDateOnly(input.newValueDate)

  const payment = await db.payment.findUnique({
    where: { id: input.paymentId },
    include: {
      submission: { select: { id: true, submissionNumber: true, memberId: true, targets: { select: { targetType: true, targetId: true } } } },
    },
  })
  if (!payment) throw new AppError('NOT_FOUND', 'Payment not found.', { statusCode: 404 })
  if (!payment.submission) {
    throw new AppError('NOT_A_RECEIPT', 'Only payments confirmed from a member receipt can have their value date corrected.', {
      statusCode: 409,
    })
  }
  if (payment.status !== PaymentStatus.CONFIRMED) {
    throw new AppError('INVALID_STATUS', 'A reversed payment cannot be corrected.', { statusCode: 409 })
  }
  if (!canReviewTargets(input.actor, payment.submission.targets.map((t) => t.targetType))) {
    throw new AppError('FORBIDDEN', 'You do not have permission to correct this payment.', { statusCode: 403 })
  }
  if (payment.memberId === input.actor.id) {
    throw new AppError('SELF_REVIEW_FORBIDDEN', 'You cannot correct your own payment.', { statusCode: 403 })
  }
  const oldValueDate = formatDateOnly(payment.valueDate)
  if (oldValueDate === input.newValueDate) {
    throw new AppError('NO_CHANGE', 'That is already the payment’s value date.', { statusCode: 400 })
  }
  const maxDays = await getSocietySetting('maxBackdateDays')
  if (Math.abs(diffDays(oldValueDate, input.newValueDate)) > maxDays && input.actor.role !== UserRole.OWNER) {
    throw new AppError(
      'OWNER_REQUIRED',
      `Moving a value date by more than ${maxDays} days needs the owner.`,
      { statusCode: 403 },
    )
  }

  return db.$transaction(async (tx) => {
    await lockMembers(tx, [payment.memberId])
    // Re-read under the lock: the payment may have been reversed or corrected meanwhile.
    const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } })
    if (current.status !== PaymentStatus.CONFIRMED || formatDateOnly(current.valueDate) !== oldValueDate) {
      throw new AppError('STALE_STATE', 'This payment was changed by someone else. Refresh and try again.', { statusCode: 409 })
    }

    const startedPlans = await savingsPlansStartedByPayment(tx, payment.id)
    if (startedPlans.length > 0) {
      throw new AppError(
        'FIRST_DEPOSIT_VALUE_DATE',
        'This payment started a savings plan, so its value date sets the plan’s start and maturity dates. Reverse it and confirm it again with the right date instead.',
        { statusCode: 409 },
      )
    }

    await tx.payment.update({ where: { id: payment.id }, data: { valueDate: newValueDate } })
    await tx.paymentSubmission.update({ where: { id: payment.submission!.id }, data: { valueDate: newValueDate } })

    const savingsIds = await onSavingsPaymentValueDateChanged(tx, {
      paymentId: payment.id,
      newValueDate,
      actorId: input.actor.id,
      asOf: today,
    })

    const allocations = await tx.paymentAllocation.findMany({
      where: { paymentId: payment.id, status: AllocationStatus.ACTIVE },
      select: { targetType: true, targetId: true },
    })
    const obligations = new Map<string, { type: 'LOAN' | 'EAJO' | 'SAVINGS'; id: string }>()
    for (const a of allocations) {
      if (a.targetType === AllocationTargetType.LOAN || a.targetType === AllocationTargetType.EAJO || a.targetType === AllocationTargetType.SAVINGS) {
        obligations.set(`${a.targetType}:${a.targetId}`, { type: a.targetType, id: a.targetId })
      }
    }
    for (const id of savingsIds) obligations.set(`SAVINGS:${id}`, { type: 'SAVINGS', id })

    const lateness: { obligationType: string; obligationId: string; accrualsCreated: number; accrualsReversed: number }[] = []
    for (const o of obligations.values()) {
      const r = await recalculateLatenessInTx(tx, { obligationType: o.type, obligationId: o.id, asOf: today, actorId: input.actor.id })
      lateness.push({
        obligationType: o.type,
        obligationId: o.id,
        accrualsCreated: r.accrualsCreated,
        accrualsReversed: r.accrualsReversed,
      })
    }

    await recordAuditEvent(
      {
        actorId: input.actor.id,
        actorRole: input.actor.role,
        affectedUserId: payment.memberId,
        action: AuditAction.PAYMENT_VALUE_DATE_CORRECTED,
        entityType: 'Payment',
        entityId: payment.id,
        outcome: AuditOutcome.SUCCESS,
        beforeState: { valueDate: oldValueDate },
        afterState: { valueDate: input.newValueDate },
        metadata: {
          paymentNumber: payment.paymentNumber,
          submissionNumber: payment.submission!.submissionNumber,
          reason,
          lateness,
        },
      },
      tx,
    )
    // P4-02: tell the member (OQ-24: the reason is part of the record they see).
    await enqueuePaymentValueDateChanged(tx, {
      paymentId: payment.id,
      paymentNumber: payment.paymentNumber,
      memberId: payment.memberId,
      oldDate: oldValueDate,
      newDate: input.newValueDate,
      reason,
      targets: payment.submission!.targets,
      actorId: input.actor.id,
    })

    return { paymentId: payment.id, oldValueDate, newValueDate: input.newValueDate, lateness }
  })
}
