'use server'

import {
  createPaymentSubmission,
  confirmPaymentSubmission,
  rejectPaymentSubmission,
  resubmitPaymentSubmission,
  reversePayment,
  CreatePaymentSubmissionInput,
  ConfirmPaymentSubmissionInput,
  ReversePaymentInput,
} from '@/lib/services/payments.service'
import {
  requestDisbursement,
  approveDisbursement,
  disbursePayment,
  RequestDisbursementInput,
  ApproveDisbursementInput,
  DisbursePaymentInput,
} from '@/lib/services/disbursement.service'
import {
  applyWallet,
  WalletTargetInput,
} from '@/lib/services/wallet.service'
import {
  requireAuthenticatedSession,
  requireStaffSession,
  requirePermission,
  requireAnyPermission,
} from '@/lib/authz/guards'
import { REVIEW_QUEUE_PERMISSIONS, assertCanReviewSubmission } from '@/lib/services/payment-review.service'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { revalidatePath } from 'next/cache'

/**
 * Server action to create a payment submission (§2.10, §3.4.1)
 */
export async function createPaymentSubmissionAction(
  input: CreatePaymentSubmissionInput,
) {
  try {
    const actor = await requireAuthenticatedSession()
    // Members can only submit payments for themselves unless staff
    const memberId =
      actor.role === UserRole.USER ? actor.id : input.memberId || actor.id

    const result = await createPaymentSubmission({
      ...input,
      memberId,
    })

    try {
      revalidatePath('/dashboard')
      revalidatePath('/admin/transactions')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'createPaymentSubmissionAction',
      fallbackMessage: 'Failed to submit payment receipt.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to confirm a payment submission (§2.10, §2.12)
 */
export async function confirmPaymentSubmissionAction(
  input: Omit<ConfirmPaymentSubmissionInput, 'confirmedById'>,
) {
  try {
    // P3-07: same rule as the review queue — the product's review permission (or the general
    // TRANSACTIONS_REVIEW); the reviewer comes from the guard, never from the input.
    const staff = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    await assertCanReviewSubmission(staff, input.submissionId)

    const result = await confirmPaymentSubmission({
      submissionId: input.submissionId,
      confirmedAmount: input.confirmedAmount,
      valueDate: input.valueDate,
      valueDateChangeReason: input.valueDateChangeReason,
      allowDuplicateOverride: input.allowDuplicateOverride,
      confirmedById: staff.id,
      isOwner: staff.role === UserRole.OWNER,
    })

    try {
      revalidatePath('/admin/transactions')
      revalidatePath('/dashboard')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'confirmPaymentSubmissionAction',
      fallbackMessage: 'Failed to confirm payment submission.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to reject a payment submission (§2.10)
 */
export async function rejectPaymentSubmissionAction(params: {
  submissionId: string
  rejectionReason: string
}) {
  try {
    const staff = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
    await assertCanReviewSubmission(staff, params.submissionId)

    const result = await rejectPaymentSubmission({
      submissionId: params.submissionId,
      reviewerId: staff.id,
      rejectionReason: params.rejectionReason,
    })

    try {
      revalidatePath('/admin/transactions')
      revalidatePath('/dashboard')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'rejectPaymentSubmissionAction',
      fallbackMessage: 'Failed to reject payment submission.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to resubmit a rejected payment submission
 */
export async function resubmitPaymentSubmissionAction(params: {
  rejectedSubmissionId: string
  input: Omit<CreatePaymentSubmissionInput, 'memberId'>
}) {
  try {
    await requireAuthenticatedSession()

    const result = await resubmitPaymentSubmission(
      params.rejectedSubmissionId,
      params.input,
    )

    try {
      revalidatePath('/dashboard')
      revalidatePath('/admin/transactions')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'resubmitPaymentSubmissionAction',
      fallbackMessage: 'Failed to resubmit payment receipt.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to reverse a confirmed payment (§2.10)
 */
export async function reversePaymentAction(input: {
  paymentId: string
  reversalReason: string
}) {
  try {
    const staff = await requirePermission(AdminPermission.PAYMENTS_REVERSE)

    const result = await reversePayment({
      paymentId: input.paymentId,
      reversedById: staff.id,
      reversalReason: input.reversalReason,
      isOwner: staff.role === UserRole.OWNER,
    })

    try {
      revalidatePath('/admin/transactions')
      revalidatePath('/dashboard')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'reversePaymentAction',
      fallbackMessage: 'Failed to reverse payment.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to request a disbursement (§3.4.5)
 */
export async function requestDisbursementAction(
  input: Omit<RequestDisbursementInput, 'requestedById'>,
) {
  try {
    const staff = await requireStaffSession()

    const result = await requestDisbursement({
      ...input,
      requestedById: staff.id,
    })

    try {
      revalidatePath('/admin/disbursements')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'requestDisbursementAction',
      fallbackMessage: 'Failed to request disbursement.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to approve a disbursement
 */
export async function approveDisbursementAction(disbursementId: string) {
  try {
    const staff = await requirePermission(AdminPermission.LOANS_DISBURSE)

    const result = await approveDisbursement({
      disbursementId,
      approvedById: staff.id,
    })

    try {
      revalidatePath('/admin/disbursements')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'approveDisbursementAction',
      fallbackMessage: 'Failed to approve disbursement.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to execute a disbursement
 */
export async function disbursePaymentAction(input: {
  disbursementId: string
  bankReference: string
  valueDate: Date | string
}) {
  try {
    const staff = await requirePermission(AdminPermission.LOANS_DISBURSE)

    const result = await disbursePayment({
      ...input,
      disbursedById: staff.id,
      actorStaff: staff,
    })

    try {
      revalidatePath('/admin/disbursements')
      revalidatePath('/dashboard')
    } catch {}

    return { success: true, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'disbursePaymentAction',
      fallbackMessage: 'Failed to execute disbursement.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

/**
 * Server action to apply available wallet balance to member obligations (§2.11, D-11, D-12, P3-06)
 */
export async function applyWalletAction(input: {
  memberId?: string
  targets?: WalletTargetInput[]
  requestedAmount?: number | string
  idempotencyKey?: string
}) {
  try {
    const actor = await requireAuthenticatedSession()
    const targetMemberId =
      actor.role === UserRole.USER ? actor.id : input.memberId || actor.id

    const result = await applyWallet({
      memberId: targetMemberId,
      mode: 'MEMBER',
      targets: input.targets,
      requestedAmount: input.requestedAmount,
      actorId: actor.id,
      idempotencyKey: input.idempotencyKey,
    })

    try {
      revalidatePath(`/dashboard/${targetMemberId}`)
      revalidatePath(`/dashboard/${targetMemberId}/loans`)
      revalidatePath(`/dashboard/${targetMemberId}/eajo`)
      revalidatePath(`/dashboard/${targetMemberId}/savings`)
      revalidatePath(`/dashboard/${targetMemberId}/transactions`)
    } catch {}

    return {
      success: true,
      data: {
        paymentId: result.payment?.id ?? null,
        paymentNumber: result.payment?.paymentNumber ?? null,
        totalSpent: result.payment ? Number(result.payment.totalConfirmedAmount) : 0,
        breakdown: result.breakdown,
        availableBalanceAfter: Number(result.walletSummaryAfter.availableBalance),
        idempotentReplay: result.idempotentReplay,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'applyWalletAction',
      fallbackMessage: 'Failed to apply wallet funds.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

