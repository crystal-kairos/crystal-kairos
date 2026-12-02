'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { AdminPermission } from '@/generated/prisma/enums'
import { assertTargetUserIsMember, requireMemberSession, requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  approveWalletWithdrawal,
  cancelWalletWithdrawal,
  markWalletWithdrawalFailed,
  recordWalletWithdrawalPaid,
  rejectWalletWithdrawal,
  requestWalletWithdrawal,
} from '@/lib/services/withdrawal.service'
import { applyWallet } from '@/lib/services/wallet.service'

/*
 * Wallet withdrawal actions (PR P3-08). Member identity, permissions and step-up come from the
 * live session; amounts and statuses are re-validated by lib/services/withdrawal.service.ts under
 * the member lock.
 */

function revalidateWallet(memberId?: string) {
  try {
    revalidatePath('/admin/wallet-withdrawals')
    if (memberId) {
      revalidatePath(`/dashboard/${memberId}`)
      revalidatePath(`/dashboard/${memberId}/wallet`)
    }
  } catch {
    // outside a Next.js request (tests)
  }
}

async function memberIdOf(withdrawalId: string) {
  const w = await prisma.walletWithdrawal.findUnique({ where: { id: withdrawalId }, select: { memberId: true } })
  return w?.memberId
}

const requestSchema = z.object({
  amount: z.union([z.string(), z.number()]),
  bankAccountId: z.string().uuid().optional().nullable(),
  idempotencyKey: z.string().min(8).max(100),
})

/** Member: request a withdrawal to a verified account. Needs step-up (P1-07). */
export const requestWalletWithdrawalAction = async (input: {
  amount: string | number
  bankAccountId?: string | null
  idempotencyKey: string
}) => {
  try {
    const actor = await requireMemberSession()
    await assertTargetUserIsMember(actor.id)
    const data = requestSchema.parse(input)
    await requireStepUp(actor)
    // §2.11: due obligations are paid from the wallet first, in their own transaction so the
    // payment stands even when the request is then refused (the service re-checks under its lock).
    await applyWallet({ memberId: actor.id, mode: 'AUTO', actorId: actor.id })
    const w = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, {
        memberId: actor.id,
        amount: String(data.amount),
        bankAccountId: data.bankAccountId ?? null,
        idempotencyKey: `wallet-withdrawal-request:${actor.id}:${data.idempotencyKey}`,
      }),
    )
    revalidateWallet(actor.id)
    return { success: true, data: { id: w.id, withdrawalNumber: w.withdrawalNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'requestWalletWithdrawalAction',
      fallbackMessage: 'Failed to request the withdrawal.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Member: cancel their own request while it is still waiting for approval. */
export const cancelWalletWithdrawalAction = async (withdrawalId: string) => {
  try {
    const actor = await requireMemberSession()
    await prisma.$transaction((tx) => cancelWalletWithdrawal(tx, { withdrawalId, memberId: actor.id }))
    revalidateWallet(actor.id)
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'cancelWalletWithdrawalAction',
      fallbackMessage: 'Failed to cancel the withdrawal.',
      context: { withdrawalId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Staff (WALLET_WITHDRAWALS_REVIEW): approve. Needs step-up. */
export const approveWalletWithdrawalAction = async (withdrawalId: string) => {
  try {
    const actor = await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
    await requireStepUp(actor)
    const res = await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId, actor }))
    revalidateWallet(res.withdrawal.memberId)
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'approveWalletWithdrawalAction',
      fallbackMessage: 'Failed to approve the withdrawal.',
      context: { withdrawalId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Staff (WALLET_WITHDRAWALS_REVIEW): record the transfer, under dual control (A-19). Needs step-up. */
export const recordWalletWithdrawalPaidAction = async (input: {
  withdrawalId: string
  valueDate: string
  bankReference: string
  evidenceFileId: string
}) => {
  try {
    const actor = await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
    await requireStepUp(actor)
    const res = await prisma.$transaction((tx) =>
      recordWalletWithdrawalPaid(tx, {
        withdrawalId: input.withdrawalId,
        actor,
        valueDate: input.valueDate,
        bankReference: input.bankReference,
        evidenceFileId: input.evidenceFileId,
      }),
    )
    revalidateWallet(res.withdrawal.memberId)
    return { success: true, data: { singleOperator: res.singleOperator } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'recordWalletWithdrawalPaidAction',
      fallbackMessage: 'Failed to record the payment.',
      context: { withdrawalId: input.withdrawalId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Staff (WALLET_WITHDRAWALS_REVIEW): reject a request or an unpaid approval; releases the hold. */
export const rejectWalletWithdrawalAction = async (withdrawalId: string, reason: string) => {
  try {
    const actor = await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
    await prisma.$transaction((tx) => rejectWalletWithdrawal(tx, { withdrawalId, actor, reason }))
    revalidateWallet(await memberIdOf(withdrawalId))
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'rejectWalletWithdrawalAction',
      fallbackMessage: 'Failed to reject the withdrawal.',
      context: { withdrawalId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Staff (WALLET_WITHDRAWALS_REVIEW): the transfer of an approved withdrawal failed; releases the hold. */
export const markWalletWithdrawalFailedAction = async (withdrawalId: string, reason: string) => {
  try {
    const actor = await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
    await prisma.$transaction((tx) => markWalletWithdrawalFailed(tx, { withdrawalId, actor, reason }))
    revalidateWallet(await memberIdOf(withdrawalId))
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'markWalletWithdrawalFailedAction',
      fallbackMessage: 'Failed to update the withdrawal.',
      context: { withdrawalId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
