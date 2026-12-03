'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { AdminPermission, BankStatementPostingKind, BankStatementPostingStatus } from '@/generated/prisma/enums'
import { requireOwner, requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  approveBankStatementPosting,
  cancelBankStatementPosting,
  draftBankStatementPosting,
  getPendingBankPostingSummary,
  latestReconciledDate,
  listBankStatementPostings,
  rejectBankStatementPosting,
  reverseBankStatementPosting,
  type BankPostingView,
} from '@/lib/services/bank-statement-posting.service'
import { formatDateOnly } from '@/lib/domain/dates'

/*
 * Bank charges and interest (P3-10B, owner decision OQ-30). Drafting and cancelling need
 * RECONCILIATION_MANAGE; approving, rejecting and reversing need the OWNER (approve and reverse
 * change the ledger, so they also need step-up). The service re-checks status under a lock.
 */

function revalidateBankPostings() {
  try {
    revalidatePath('/admin/reconciliation')
    revalidatePath('/admin/reconciliation/bank-postings')
    revalidatePath('/admin')
  } catch {
    // outside a Next.js request (tests)
  }
}

const draftSchema = z.object({
  kind: z.enum([BankStatementPostingKind.BANK_CHARGE, BankStatementPostingKind.BANK_INTEREST]),
  amount: z.union([z.string().min(1), z.number()]),
  valueDate: z.string().min(1),
  statementNarration: z.string().trim().min(1).max(300),
  bankReference: z.string().trim().max(100).optional().nullable(),
  evidenceFileId: z.string().uuid(),
  reason: z.string().max(1000),
  idempotencyKey: z.string().min(8).max(100),
})

/** Draft a bank charge or bank interest seen on the statement; it waits for the owner. */
export const draftBankPostingAction = async (input: z.input<typeof draftSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = draftSchema.parse(input)
    const res = await prisma.$transaction((tx) =>
      draftBankStatementPosting(tx, {
        actor,
        kind: data.kind,
        amount: String(data.amount),
        valueDate: data.valueDate,
        statementNarration: data.statementNarration,
        bankReference: data.bankReference ?? null,
        evidenceFileId: data.evidenceFileId,
        reason: data.reason,
        idempotencyKey: `bank-posting:${actor.id}:${data.idempotencyKey}`,
      }),
    )
    revalidateBankPostings()
    return { success: true, data: { id: res.posting.id, postingNumber: res.posting.postingNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'draftBankPostingAction', fallbackMessage: 'Failed to save the item.' })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const decideSchema = z.object({ postingId: z.string().uuid(), note: z.string().max(1000).optional().nullable() })

/** OWNER: approve and post to the ledger (step-up). */
export const approveBankPostingAction = async (input: z.input<typeof decideSchema>) => {
  try {
    const actor = await requireOwner()
    const data = decideSchema.parse(input)
    await requireStepUp(actor)
    const posting = await prisma.$transaction((tx) =>
      approveBankStatementPosting(tx, { actor, postingId: data.postingId, note: data.note ?? null }),
    )
    revalidateBankPostings()
    return { success: true, data: { postingNumber: posting.postingNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'approveBankPostingAction',
      fallbackMessage: 'Failed to approve the item.',
      context: { postingId: input?.postingId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const reasonSchema = z.object({ postingId: z.string().uuid(), reason: z.string().max(1000) })

/** OWNER: reject a draft (reason required). */
export const rejectBankPostingAction = async (input: z.input<typeof reasonSchema>) => {
  try {
    const actor = await requireOwner()
    const data = reasonSchema.parse(input)
    await prisma.$transaction((tx) => rejectBankStatementPosting(tx, { actor, ...data }))
    revalidateBankPostings()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'rejectBankPostingAction',
      fallbackMessage: 'Failed to reject the item.',
      context: { postingId: input?.postingId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const cancelSchema = z.object({ postingId: z.string().uuid(), reason: z.string().max(1000).optional().nullable() })

/** The person who drafted it (or the OWNER) withdraws a draft. */
export const cancelBankPostingAction = async (input: z.input<typeof cancelSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = cancelSchema.parse(input)
    await prisma.$transaction((tx) => cancelBankStatementPosting(tx, { actor, postingId: data.postingId, reason: data.reason ?? null }))
    revalidateBankPostings()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'cancelBankPostingAction',
      fallbackMessage: 'Failed to cancel the item.',
      context: { postingId: input?.postingId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** OWNER: reverse a posted item (step-up); the reversal is dated today. */
export const reverseBankPostingAction = async (input: z.input<typeof reasonSchema>) => {
  try {
    const actor = await requireOwner()
    const data = reasonSchema.parse(input)
    await requireStepUp(actor)
    await prisma.$transaction((tx) => reverseBankStatementPosting(tx, { actor, ...data }))
    revalidateBankPostings()
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'reverseBankPostingAction',
      fallbackMessage: 'Failed to reverse the item.',
      context: { postingId: input?.postingId },
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

// ---------------------------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------------------------

export type BankPostingFilter = BankStatementPostingStatus | 'ALL'

/** Postings list for the bank-postings page (and a reconciliation's period when from/to are given). */
export const getBankPostings = async (filter: { status?: BankPostingFilter; from?: string | null; to?: string | null } = {}) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const status = filter.status && filter.status !== 'ALL' ? z.nativeEnum(BankStatementPostingStatus).parse(filter.status) : null
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()
    const [rows, closed] = await Promise.all([
      listBankStatementPostings(prisma, { status, from: day.parse(filter.from), to: day.parse(filter.to) }),
      latestReconciledDate(prisma),
    ])
    return {
      success: true,
      data: {
        rows: rows as BankPostingView[],
        isOwner: actor.role === 'OWNER',
        actorId: actor.id,
        reconciledThrough: closed ? formatDateOnly(closed) : null,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'getBankPostings', fallbackMessage: 'Failed to load bank postings.' })
    return { success: false, error: err.error, code: err.code, data: null }
  }
}

/** Dashboard alert for the OWNER: drafts waiting for approval. Null for everyone else. */
export const getPendingBankPostingAlert = async () => {
  try {
    await requireOwner()
    return { success: true, data: await getPendingBankPostingSummary(prisma) }
  } catch {
    return { success: false, data: null }
  }
}
