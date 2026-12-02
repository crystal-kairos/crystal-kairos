'use server'

/**
 * P3-07 — admin payment-review queue actions. The acting staff member always comes from the
 * guard (never from the browser); which receipts they may act on comes from their product
 * review permissions (see `lib/services/payment-review.service.ts`).
 */
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { UserRole } from '@/generated/prisma/enums'
import { requireAnyPermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { validateAmount } from '@/lib/validation/money'
import { confirmPaymentSubmission, rejectPaymentSubmission } from '@/lib/services/payments.service'
import {
  REVIEW_QUEUE_PERMISSIONS,
  assertCanReviewSubmission,
  getPaymentReviewItem,
  listPaymentReviewQueue,
  listRecentlyConfirmed,
  type ReviewQueueFilters,
} from '@/lib/services/payment-review.service'
import { correctPaymentValueDate } from '@/lib/services/payment-value-date.service'
import { listMoneyOutQueue } from '@/lib/services/money-out-queue.service'
import { ADMIN_NAV_SECTION_PERMISSIONS } from '@/lib/authz/permissions'

const MONEY_OUT_PERMISSIONS = ADMIN_NAV_SECTION_PERMISSIONS.payouts

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a calendar date.')

function revalidateQueue(memberId?: string) {
  try {
    revalidatePath('/admin/verification')
    revalidatePath('/admin')
    if (memberId) revalidatePath(`/dashboard/${memberId}`, 'layout')
  } catch {
    // revalidatePath is unavailable outside a Next.js request (tests)
  }
}

export const getPaymentReviewQueueAction = async (filters: ReviewQueueFilters = {}) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const data = await listPaymentReviewQueue(actor, filters)
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getPaymentReviewQueueAction',
      fallbackMessage: 'The review queue could not be loaded.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const getRecentlyConfirmedAction = async (filters: { search?: string; page?: number } = {}) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const data = await listRecentlyConfirmed(actor, filters)
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getRecentlyConfirmedAction',
      fallbackMessage: 'Confirmed payments could not be loaded.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const getPaymentReviewItemAction = async (submissionId: string) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const data = await getPaymentReviewItem(actor, z.string().uuid().parse(submissionId))
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getPaymentReviewItemAction',
      fallbackMessage: 'The receipt could not be loaded.',
      context: { submissionId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const confirmSchema = z.object({
  submissionId: z.string().uuid(),
  confirmedAmount: z.union([z.number(), z.string()]).optional(),
  valueDate: dateSchema.optional(),
  valueDateChangeReason: z.string().trim().max(300).optional(),
  allowDuplicateOverride: z.boolean().optional(),
})

/** Confirm a receipt from the queue: confirmed amount and value date (default = paid-on date). */
export const confirmReceiptAction = async (input: z.input<typeof confirmSchema>) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const parsed = confirmSchema.parse(input)
    const submission = await assertCanReviewSubmission(actor, parsed.submissionId)
    const result = await confirmPaymentSubmission({
      submissionId: parsed.submissionId,
      confirmedById: actor.id,
      confirmedAmount:
        parsed.confirmedAmount !== undefined && parsed.confirmedAmount !== ''
          ? validateAmount(parsed.confirmedAmount, 'confirmedAmount')
          : undefined,
      valueDate: parsed.valueDate,
      valueDateChangeReason: parsed.valueDateChangeReason || undefined,
      allowDuplicateOverride: parsed.allowDuplicateOverride,
      isOwner: actor.role === UserRole.OWNER,
    })
    revalidateQueue(submission.memberId)
    return { success: true, data: { paymentId: result.payment.id, paymentNumber: result.payment.paymentNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'confirmReceiptAction',
      fallbackMessage: 'The receipt could not be confirmed.',
      context: { submissionId: input?.submissionId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const rejectSchema = z.object({
  submissionId: z.string().uuid(),
  reason: z.string().trim(),
})

/** Reject a receipt with a reason the member will see; they can upload a new one. */
export const rejectReceiptAction = async (input: z.input<typeof rejectSchema>) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const parsed = rejectSchema.parse(input)
    const submission = await assertCanReviewSubmission(actor, parsed.submissionId)
    await rejectPaymentSubmission({
      submissionId: parsed.submissionId,
      reviewerId: actor.id,
      rejectionReason: parsed.reason,
    })
    revalidateQueue(submission.memberId)
    return { success: true, data: { submissionId: parsed.submissionId } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'rejectReceiptAction',
      fallbackMessage: 'The receipt could not be rejected.',
      context: { submissionId: input?.submissionId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const correctSchema = z.object({
  paymentId: z.string().uuid(),
  newValueDate: dateSchema,
  reason: z.string().trim(),
})

/** Correct a confirmed payment's value date (re-runs lateness, savings interest and forfeiture). */
export const correctPaymentValueDateAction = async (input: z.input<typeof correctSchema>) => {
  try {
    const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    const parsed = correctSchema.parse(input)
    const data = await correctPaymentValueDate({ ...parsed, actor })
    revalidateQueue()
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'correctPaymentValueDateAction',
      fallbackMessage: 'The value date could not be corrected.',
      context: { paymentId: input?.paymentId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** P3-07 money-out overview (loans ready to pay, payouts requested/approved). */
export const getMoneyOutQueueAction = async () => {
  try {
    const actor = await requireAnyPermission(MONEY_OUT_PERMISSIONS)
    const data = await listMoneyOutQueue(actor)
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMoneyOutQueueAction',
      fallbackMessage: 'The payouts queue could not be loaded.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
