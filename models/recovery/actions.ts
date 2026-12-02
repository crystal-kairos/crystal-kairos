'use server'

/**
 * Recovery-case server actions (P3-06B, §2.4). Every action derives the actor from the session,
 * checks its permission and validates input; amounts and statuses come from the server.
 * Execution additionally requires a fresh step-up and enforces dual control (A-19).
 */
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { AdminPermission } from '@/generated/prisma/enums'
import { requireOwner, requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  executeRecovery,
  holdCase,
  issueFinalNotice,
  releaseHold,
  waivePenalties,
  writeOffCase,
} from '@/lib/services/recovery.service'
import { deliverRecoveryNotices } from '@/lib/services/recovery-notifications'

const caseIdSchema = z.string().uuid('Invalid case.')
const moneyString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Enter an amount in naira, e.g. 1500 or 1500.50.')

function revalidateRecovery(caseId?: string) {
  try {
    revalidatePath('/admin/recovery')
    if (caseId) revalidatePath(`/admin/recovery/${caseId}`)
  } catch {
    // Ignored outside a Next.js request
  }
}

export async function issueFinalNoticeAction(caseId: string) {
  try {
    const staff = await requirePermission(AdminPermission.RECOVERY_MANAGE)
    const id = caseIdSchema.parse(caseId)
    const res = await issueFinalNotice({ caseId: id, staff })
    await deliverRecoveryNotices(res.notices, staff.id)
    revalidateRecovery(id)
    return {
      success: true as const,
      data: { noticeDeadline: res.noticeDeadline, amountDue: res.amountDue.toFixed(2) },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'issueFinalNoticeAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const holdSchema = z.object({
  caseId: caseIdSchema,
  reason: z.string().trim().min(3, 'Give a reason for the hold.').max(500),
  holdUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date.')
    .optional()
    .or(z.literal('').transform(() => undefined)),
})

export async function holdRecoveryCaseAction(input: { caseId: string; reason: string; holdUntil?: string }) {
  try {
    const staff = await requirePermission(AdminPermission.RECOVERY_MANAGE)
    const data = holdSchema.parse(input)
    const res = await holdCase({ caseId: data.caseId, staff, reason: data.reason, holdUntil: data.holdUntil ?? null })
    revalidateRecovery(data.caseId)
    return { success: true as const, data: { status: res.status } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'holdRecoveryCaseAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function releaseRecoveryHoldAction(caseId: string) {
  try {
    const staff = await requirePermission(AdminPermission.RECOVERY_MANAGE)
    const id = caseIdSchema.parse(caseId)
    const res = await releaseHold({ caseId: id, staff })
    revalidateRecovery(id)
    return { success: true as const, data: { status: res.status } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'releaseRecoveryHoldAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const waiveSchema = z.object({
  caseId: caseIdSchema,
  reason: z.string().trim().min(3, 'Give a reason for the waiver.').max(500),
  amount: moneyString.optional().or(z.literal('').transform(() => undefined)),
})

export async function waiveRecoveryPenaltiesAction(input: { caseId: string; reason: string; amount?: string }) {
  try {
    const staff = await requirePermission(AdminPermission.PENALTY_WAIVE)
    const data = waiveSchema.parse(input)
    const res = await waivePenalties({ caseId: data.caseId, staff, reason: data.reason, amount: data.amount ?? null })
    revalidateRecovery(data.caseId)
    return {
      success: true as const,
      data: { waived: res.waived.toFixed(2), closed: res.closed, remainingDue: res.remainingDue.toFixed(2) },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'waiveRecoveryPenaltiesAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const executeSchema = z.object({
  caseId: caseIdSchema,
  attemptNumber: z.number().int().min(1),
  confirmGuarantorStage: z.boolean(),
  expected: z.object({ wallet: moneyString, ownSavings: moneyString, guarantor: moneyString }),
})

/** Approves and executes a recovery attempt. Requires RECOVERY_EXECUTE and a fresh step-up. */
export async function executeRecoveryAction(input: {
  caseId: string
  attemptNumber: number
  confirmGuarantorStage: boolean
  expected: { wallet: string; ownSavings: string; guarantor: string }
}) {
  try {
    const staff = await requirePermission(AdminPermission.RECOVERY_EXECUTE)
    await requireStepUp(staff)
    const data = executeSchema.parse(input)
    const res = await executeRecovery({
      caseId: data.caseId,
      staff,
      attemptNumber: data.attemptNumber,
      confirmGuarantorStage: data.confirmGuarantorStage,
      expected: data.expected,
    })
    if (!res.idempotentReplay) await deliverRecoveryNotices(res.notices, staff.id)
    revalidateRecovery(data.caseId)
    return {
      success: true as const,
      data: {
        status: res.status,
        total: res.total.toFixed(2),
        wallet: res.wallet.toFixed(2),
        ownSavings: res.ownSavings.toFixed(2),
        guarantor: res.guarantor.toFixed(2),
        residual: res.residual.toFixed(2),
        idempotentReplay: res.idempotentReplay,
        singleOperator: res.singleOperator,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'executeRecoveryAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const writeOffSchema = z.object({
  caseId: caseIdSchema,
  reason: z.string().trim().min(3, 'Give a reason for the write-off.').max(500),
})

/** OWNER-only write-off of what is still due on a case (OQ-19 option a). Requires a fresh step-up. */
export async function writeOffRecoveryCaseAction(input: { caseId: string; reason: string }) {
  try {
    const owner = await requireOwner()
    await requireStepUp(owner)
    const data = writeOffSchema.parse(input)
    const res = await writeOffCase({ caseId: data.caseId, staff: owner, reason: data.reason })
    revalidateRecovery(data.caseId)
    return { success: true as const, data: { writtenOff: res.writtenOff.toFixed(2) } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'writeOffRecoveryCaseAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
