'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  assignUnidentifiedDeposit,
  closeBankReconciliation,
  matchUnidentifiedDeposit,
  openBankReconciliation,
  recordUnidentifiedDeposit,
  refundUnidentifiedDeposit,
  setReconciliationItemMatched,
  updateBankReconciliation,
} from '@/lib/services/reconciliation.service'

/*
 * Unidentified deposits and bank reconciliation (PR P3-10). Every action needs
 * RECONCILIATION_MANAGE from the live session; ids, amounts and statuses are re-validated by
 * lib/services/reconciliation.service.ts under the deposit / reconciliation lock. Refunds send
 * money out of the cooperative, so they also need step-up (P1-07).
 */

function revalidateReconciliation(memberId?: string | null) {
  try {
    revalidatePath('/admin/reconciliation')
    revalidatePath('/admin/reconciliation/unidentified')
    revalidatePath('/admin')
    if (memberId) revalidatePath(`/dashboard/${memberId}`)
  } catch {
    // outside a Next.js request (tests)
  }
}

const money = z.union([z.string().min(1), z.number()])

const recordSchema = z.object({
  amount: money,
  valueDate: z.string().min(1),
  bankReference: z.string().trim().min(1).max(100),
  narration: z.string().max(500).optional().nullable(),
  senderName: z.string().max(200).optional().nullable(),
  evidenceFileId: z.string().uuid(),
  reason: z.string().max(1000),
  idempotencyKey: z.string().min(8).max(100),
})

/** Record a bank credit with no matching receipt (posts cash → suspense once). */
export const recordUnidentifiedDepositAction = async (input: z.input<typeof recordSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = recordSchema.parse(input)
    const res = await prisma.$transaction((tx) =>
      recordUnidentifiedDeposit(tx, {
        actor,
        amount: String(data.amount),
        valueDate: data.valueDate,
        bankReference: data.bankReference,
        narration: data.narration ?? null,
        senderName: data.senderName ?? null,
        evidenceFileId: data.evidenceFileId,
        reason: data.reason,
        idempotencyKey: `unidentified-deposit:${actor.id}:${data.idempotencyKey}`,
      }),
    )
    revalidateReconciliation()
    return { success: true, data: { id: res.deposit.id, depositNumber: res.deposit.depositNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'recordUnidentifiedDepositAction',
      fallbackMessage: 'Failed to record the deposit.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const assignSchema = z.object({
  depositId: z.string().uuid(),
  memberId: z.string().uuid(),
  targetType: z.enum(['WALLET', 'LOAN', 'EAJO', 'SAVINGS']),
  targetId: z.string().uuid().optional().nullable(),
  reason: z.string().max(1000),
})

/** Assign a deposit in suspense to a member's wallet or one of their obligations. */
export const assignUnidentifiedDepositAction = async (input: z.input<typeof assignSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = assignSchema.parse(input)
    const res = await prisma.$transaction((tx) =>
      assignUnidentifiedDeposit(tx, {
        actor,
        depositId: data.depositId,
        memberId: data.memberId,
        target: { type: data.targetType, id: data.targetId ?? null },
        reason: data.reason,
      }),
    )
    revalidateReconciliation(data.memberId)
    return { success: true, data: { paymentNumber: res.payment.paymentNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'assignUnidentifiedDepositAction',
      fallbackMessage: 'Failed to assign the deposit.',
      context: { depositId: input?.depositId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const matchSchema = z.object({
  depositId: z.string().uuid(),
  submissionId: z.string().uuid(),
  reason: z.string().max(1000),
})

/** Match a deposit to a member's pending receipt (confirms the receipt without new cash). */
export const matchUnidentifiedDepositAction = async (input: z.input<typeof matchSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = matchSchema.parse(input)
    const res = await prisma.$transaction((tx) =>
      matchUnidentifiedDeposit(tx, { actor, depositId: data.depositId, submissionId: data.submissionId, reason: data.reason }),
    )
    revalidateReconciliation(res.deposit.memberId)
    try {
      revalidatePath('/admin/verification')
    } catch {
      // outside a Next.js request (tests)
    }
    return { success: true, data: { paymentNumber: res.payment.paymentNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'matchUnidentifiedDepositAction',
      fallbackMessage: 'Failed to match the deposit.',
      context: { depositId: input?.depositId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const refundSchema = z.object({
  depositId: z.string().uuid(),
  recipientName: z.string().max(200),
  bankName: z.string().max(100),
  accountNumber: z.string().max(20),
  bankReference: z.string().max(100),
  valueDate: z.string().min(1),
  evidenceFileId: z.string().uuid(),
  reason: z.string().max(1000),
})

/** Record that a deposit was sent back to the sender. Needs step-up. */
export const refundUnidentifiedDepositAction = async (input: z.input<typeof refundSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = refundSchema.parse(input)
    await requireStepUp(actor)
    await prisma.$transaction((tx) => refundUnidentifiedDeposit(tx, { actor, ...data }))
    revalidateReconciliation()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'refundUnidentifiedDepositAction',
      fallbackMessage: 'Failed to record the refund.',
      context: { depositId: input?.depositId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const openSchema = z.object({
  asOfDate: z.string().min(1),
  periodStart: z.string().optional().nullable(),
  statementBalance: money,
  notes: z.string().max(2000).optional().nullable(),
})

/** Start a reconciliation for a statement date. */
export const openBankReconciliationAction = async (input: z.input<typeof openSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = openSchema.parse(input)
    const rec = await prisma.$transaction((tx) =>
      openBankReconciliation(tx, {
        actor,
        asOfDate: data.asOfDate,
        periodStart: data.periodStart || null,
        statementBalance: String(data.statementBalance),
        notes: data.notes ?? null,
      }),
    )
    revalidateReconciliation()
    return { success: true, data: { id: rec.id } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'openBankReconciliationAction',
      fallbackMessage: 'Failed to start the reconciliation.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const updateSchema = z.object({
  reconciliationId: z.string().uuid(),
  statementBalance: money.optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
})

/** Change the statement balance or notes of an open reconciliation. */
export const updateBankReconciliationAction = async (input: z.input<typeof updateSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = updateSchema.parse(input)
    await prisma.$transaction((tx) =>
      updateBankReconciliation(tx, {
        actor,
        reconciliationId: data.reconciliationId,
        statementBalance: data.statementBalance === undefined || data.statementBalance === null ? null : String(data.statementBalance),
        notes: data.notes,
      }),
    )
    revalidateReconciliation()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'updateBankReconciliationAction',
      fallbackMessage: 'Failed to save the reconciliation.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const tickSchema = z.object({
  reconciliationId: z.string().uuid(),
  journalEntryId: z.string().uuid(),
  matched: z.boolean(),
})

/** Tick or untick a cash entry as found on the bank statement. */
export const setReconciliationItemMatchedAction = async (input: z.input<typeof tickSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = tickSchema.parse(input)
    await prisma.$transaction((tx) => setReconciliationItemMatched(tx, { actor, ...data }))
    revalidateReconciliation()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'setReconciliationItemMatchedAction',
      fallbackMessage: 'Failed to update the entry.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const closeSchema = z.object({
  reconciliationId: z.string().uuid(),
  outcome: z.enum(['RECONCILED', 'DISCREPANCY']),
  explanation: z.string().max(2000).optional().nullable(),
})

/** Close a reconciliation as reconciled, or record a discrepancy under investigation. */
export const closeBankReconciliationAction = async (input: z.input<typeof closeSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = closeSchema.parse(input)
    const rec = await prisma.$transaction((tx) => closeBankReconciliation(tx, { actor, ...data }))
    revalidateReconciliation()
    return { success: true, data: { status: rec.status } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'closeBankReconciliationAction',
      fallbackMessage: 'Failed to close the reconciliation.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
