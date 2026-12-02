'use server'

/**
 * P3-09 reversal server actions (§2.10, D-13, A-13). The actor comes from the session; reversals
 * need `PAYMENTS_REVERSE` and a fresh step-up; the service adds the OWNER rule (older than 30 days
 * or above `reversalOwnerThreshold`). Notices go out after the transaction commits.
 */
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { AdminPermission } from '@/generated/prisma/enums'
import { requireOwner, requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  resolveCapacityBreachAlert,
  resolveManualCorrectionTask,
  reversePayment,
} from '@/lib/services/reversal.service'
import { reverseDisbursement } from '@/lib/services/disbursement-reversal.service'
import { deliverReversalNotices } from '@/lib/services/reversal-notifications'
import { getPaymentForReversal, searchReversals } from '@/lib/services/reversal-query.service'

const idSchema = z.string().uuid('Invalid id.')
const reasonSchema = z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(500)

function revalidateReversals() {
  try {
    revalidatePath('/admin/reversals')
    revalidatePath('/admin/verification')
    revalidatePath('/admin/disbursements')
    revalidatePath('/admin/wallet-withdrawals')
    revalidatePath('/dashboard')
  } catch {
    // Ignored outside a Next.js request
  }
}

export async function searchReversalsAction(input: { q?: string; page?: number }) {
  try {
    await requirePermission(AdminPermission.PAYMENTS_REVERSE)
    const data = await searchReversals({ q: input.q?.trim().slice(0, 100), page: Math.max(1, Number(input.page) || 1) })
    return { success: true as const, data }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'searchReversalsAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function getPaymentForReversalAction(paymentId: string) {
  try {
    await requirePermission(AdminPermission.PAYMENTS_REVERSE)
    const data = await getPaymentForReversal(idSchema.parse(paymentId))
    return { success: true as const, data }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'getPaymentForReversalAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function reversePaymentAction(input: { paymentId: string; reason: string }) {
  try {
    const staff = await requirePermission(AdminPermission.PAYMENTS_REVERSE)
    await requireStepUp(staff)
    const data = z.object({ paymentId: idSchema, reason: reasonSchema }).parse(input)
    const res = await reversePayment({ paymentId: data.paymentId, reason: data.reason, actor: staff })
    if (!res.isReplay) await deliverReversalNotices(res.notices, staff.id)
    revalidateReversals()
    return {
      success: true as const,
      data: {
        paymentNumber: res.paymentNumber,
        isReplay: res.isReplay,
        reopenedPayments: res.reopenedPaymentIds.length,
        walletAbsorbed: res.walletAbsorbed.toFixed(2),
        shortfall: res.shortfall.toFixed(2),
        capacityAlerts: res.capacityAlertIds.length,
        savingsReturnedToPending: res.savingsReturnedToPending.length,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'reversePaymentAction' })
    revalidateReversals() // a refused first-deposit reversal created an owner task
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function reverseDisbursementAction(input: { disbursementId: string; reason: string }) {
  try {
    const staff = await requirePermission(AdminPermission.PAYMENTS_REVERSE)
    await requireStepUp(staff)
    const data = z.object({ disbursementId: idSchema, reason: reasonSchema }).parse(input)
    const res = await reverseDisbursement({ disbursementId: data.disbursementId, reason: data.reason, actor: staff })
    if (!res.isReplay) await deliverReversalNotices(res.notices, staff.id)
    revalidateReversals()
    return {
      success: true as const,
      data: { disbursementNumber: res.disbursementNumber, purpose: res.purpose, isReplay: res.isReplay, capacityAlerts: res.capacityAlertIds.length },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'reverseDisbursementAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function resolveCapacityAlertAction(input: { alertId: string; note: string }) {
  try {
    const staff = await requirePermission(AdminPermission.PAYMENTS_REVERSE)
    const data = z.object({ alertId: idSchema, note: reasonSchema }).parse(input)
    await resolveCapacityBreachAlert({ alertId: data.alertId, actorId: staff.id, note: data.note })
    revalidateReversals()
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'resolveCapacityAlertAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function resolveManualCorrectionAction(input: { taskId: string; note: string }) {
  try {
    const owner = await requireOwner()
    const data = z.object({ taskId: idSchema, note: reasonSchema }).parse(input)
    await resolveManualCorrectionTask({ taskId: data.taskId, actorId: owner.id, note: data.note })
    revalidateReversals()
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'resolveManualCorrectionAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
