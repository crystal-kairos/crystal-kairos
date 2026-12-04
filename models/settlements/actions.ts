'use server'

/**
 * Member settlement case actions (P3-11, §2.13). Every action derives the actor from the session:
 * SETTLEMENTS_MANAGE (or OWNER) for case work; OWNER for approving the figures and cancelling.
 * Opening (it freezes an account), approving, cancelling and recording a payout also need a fresh
 * step-up. Amounts, statuses and balances always come from the server.
 */
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  Relationship,
  SettlementCaseType,
  SettlementContactMethod,
  SettlementDocumentKind,
  UserRole,
} from '@/generated/prisma/enums'
import { requireOwner, requirePermission } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { AppError } from '@/lib/errors/app-error'
import { uploadReceipt } from '@/lib/upload'
import { bankProvider } from '@/lib/banking/paystack.provider'
import {
  SETTLEMENT_TX_OPTIONS,
  addContactLog,
  addSettlementDocument,
  addSettlementPayee,
  approveSettlement,
  cancelSettlementCase,
  closeSettlementCase,
  computeSettlement,
  markAwaitingClaim,
  openSettlementCase,
  recordSettlementPayeePaid,
  removeSettlementPayee,
  startSettlementPayouts,
} from '@/lib/services/settlement.service'

function revalidateSettlements(caseId?: string) {
  try {
    revalidatePath('/admin/settlements')
    if (caseId) revalidatePath(`/admin/settlements/${caseId}`)
  } catch {
    // outside a Next.js request (tests)
  }
}

const caseId = z.string().uuid('Invalid case.')
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date.')

async function uploadSettlementFile(file: unknown, actorId: string): Promise<string> {
  const f = file as File | null
  if (!f || typeof f.arrayBuffer !== 'function' || f.size === 0) {
    throw new AppError('VALIDATION_ERROR', 'Choose a file to upload.', { statusCode: 400, fieldErrors: { file: ['Required'] } })
  }
  const up = await uploadReceipt(Buffer.from(await f.arrayBuffer()), f.name, {
    purpose: 'settlement-documents',
    declaredMimeType: f.type,
    uploadedById: actorId,
    ownerUserId: null,
  })
  return up.fileId
}

// ---------------------------------------------------------------------------------------------

const openSchema = z.object({
  memberId: z.string().uuid('Choose a member.'),
  type: z.enum([SettlementCaseType.DECEASED, SettlementCaseType.EXIT, SettlementCaseType.OTHER]),
  eventDate: isoDate,
  reason: z.string().trim().min(3, 'Give a reason.').max(2000),
  notes: z.string().trim().max(4000).optional().nullable(),
})

/** Opens a case and freezes the member's account (step-up). */
export async function openSettlementCaseAction(input: z.input<typeof openSchema>) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = openSchema.parse(input)
    await requireStepUp(actor)
    const created = await prisma.$transaction(
      (tx) => openSettlementCase(tx, { actor, ...data, notes: data.notes ?? null }),
      SETTLEMENT_TX_OPTIONS,
    )
    revalidateSettlements(created.id)
    try {
      revalidatePath(`/admin/members/${data.memberId}`)
    } catch {}
    return { success: true as const, data: { id: created.id, caseNumber: created.caseNumber } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'openSettlementCaseAction', fallbackMessage: 'Failed to open the case.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function markAwaitingClaimAction(input: { caseId: string; note?: string | null }) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const id = caseId.parse(input.caseId)
    await prisma.$transaction((tx) => markAwaitingClaim(tx, { actor, caseId: id, note: input.note ?? null }))
    revalidateSettlements(id)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'markAwaitingClaimAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Computes (or recomputes) the figures; no money moves. */
export async function computeSettlementAction(input: { caseId: string }) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const id = caseId.parse(input.caseId)
    const summary = await prisma.$transaction((tx) => computeSettlement(tx, { actor, caseId: id }), SETTLEMENT_TX_OPTIONS)
    revalidateSettlements(id)
    return { success: true as const, data: { netPayable: summary.netPayable, blockers: summary.blockers.length } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'computeSettlementAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const approveSchema = z.object({ caseId, expectedNet: z.string().regex(/^\d+(\.\d{1,2})?$/) })

/** OWNER approves the computed figures; the money moves (step-up). */
export async function approveSettlementAction(input: z.input<typeof approveSchema>) {
  try {
    const actor = await requireOwner()
    const data = approveSchema.parse(input)
    await requireStepUp(actor)
    const res = await prisma.$transaction(
      (tx) => approveSettlement(tx, { actor, caseId: data.caseId, expectedNet: data.expectedNet }),
      SETTLEMENT_TX_OPTIONS,
    )
    revalidateSettlements(data.caseId)
    return { success: true as const, data: { netAmount: res.netAmount.toFixed(2) } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'approveSettlementAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const cancelSchema = z.object({ caseId, reason: z.string().trim().min(3, 'Give a reason.').max(2000) })

/** OWNER cancels a case opened in error, before approval (step-up). */
export async function cancelSettlementCaseAction(input: z.input<typeof cancelSchema>) {
  try {
    const actor = await requireOwner()
    const data = cancelSchema.parse(input)
    await requireStepUp(actor)
    await prisma.$transaction((tx) => cancelSettlementCase(tx, { actor, caseId: data.caseId, reason: data.reason }), SETTLEMENT_TX_OPTIONS)
    revalidateSettlements(data.caseId)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'cancelSettlementCaseAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const contactSchema = z.object({
  caseId,
  contactedOn: isoDate,
  method: z.enum(Object.values(SettlementContactMethod) as [SettlementContactMethod, ...SettlementContactMethod[]]),
  contactPerson: z.string().trim().min(2, 'Who was contacted?').max(200),
  relationship: z
    .enum(Object.values(Relationship) as [Relationship, ...Relationship[]])
    .optional()
    .nullable(),
  nextOfKinId: z.string().uuid().optional().nullable(),
  summary: z.string().trim().min(5, 'Write a short summary.').max(4000),
})

export async function addSettlementContactAction(input: z.input<typeof contactSchema>) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = contactSchema.parse(input)
    await prisma.$transaction((tx) => addContactLog(tx, { actor, ...data }))
    revalidateSettlements(data.caseId)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'addSettlementContactAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const documentKinds = Object.values(SettlementDocumentKind).filter((k) => k !== SettlementDocumentKind.PAYOUT_EVIDENCE) as [
  SettlementDocumentKind,
  ...SettlementDocumentKind[],
]

/** Uploads a claim document (private) and attaches it to the case. FormData: caseId, kind, description, file. */
export async function uploadSettlementDocumentAction(formData: FormData) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = z
      .object({ caseId, kind: z.enum(documentKinds), description: z.string().trim().max(500).optional().nullable() })
      .parse({ caseId: formData.get('caseId'), kind: formData.get('kind'), description: formData.get('description') || null })
    const fileId = await uploadSettlementFile(formData.get('file'), actor.id)
    await prisma.$transaction((tx) =>
      addSettlementDocument(tx, { actor, caseId: data.caseId, fileId, kind: data.kind, description: data.description ?? null }),
    )
    revalidateSettlements(data.caseId)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'uploadSettlementDocumentAction', fallbackMessage: 'Failed to upload the document.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const payeeSchema = z.object({
  caseId,
  name: z.string().trim().min(2, 'Enter the payee name.').max(200),
  relationship: z.enum(Object.values(Relationship) as [Relationship, ...Relationship[]]),
  nextOfKinId: z.string().uuid().optional().nullable(),
  bankCode: z.string().trim().min(1, 'Choose a bank.').max(20),
  accountNumber: z.string().trim().regex(/^\d{10}$/, 'Enter a 10-digit account number.'),
  percentage: z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/, 'Enter a percentage, e.g. 50 or 33.33.'),
})

/** Adds a payee; the account name is resolved and checked against the payee name on the server. */
export async function addSettlementPayeeAction(input: z.input<typeof payeeSchema>) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = payeeSchema.parse(input)
    const payee = await addSettlementPayee({ actor, ...data, nextOfKinId: data.nextOfKinId ?? null })
    revalidateSettlements(data.caseId)
    return { success: true as const, data: { id: payee.id, accountName: payee.accountName } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'addSettlementPayeeAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function removeSettlementPayeeAction(input: { caseId: string; payeeId: string; reason: string }) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = z
      .object({ caseId, payeeId: z.string().uuid(), reason: z.string().trim().min(3, 'Give a reason.').max(1000) })
      .parse(input)
    await prisma.$transaction((tx) => removeSettlementPayee(tx, { actor, payeeId: data.payeeId, reason: data.reason }))
    revalidateSettlements(data.caseId)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'removeSettlementPayeeAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function startSettlementPayoutsAction(input: { caseId: string }) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const id = caseId.parse(input.caseId)
    await prisma.$transaction((tx) => startSettlementPayouts(tx, { actor, caseId: id }), SETTLEMENT_TX_OPTIONS)
    revalidateSettlements(id)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'startSettlementPayoutsAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/**
 * Records a payee's transfer (step-up). FormData: caseId, payeeId, valueDate, bankReference, file.
 */
export async function recordSettlementPayeePaidAction(formData: FormData) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const data = z
      .object({
        caseId,
        payeeId: z.string().uuid(),
        valueDate: isoDate,
        bankReference: z.string().trim().min(3, 'Enter the bank reference.').max(100),
      })
      .parse({
        caseId: formData.get('caseId'),
        payeeId: formData.get('payeeId'),
        valueDate: formData.get('valueDate'),
        bankReference: formData.get('bankReference'),
      })
    await requireStepUp(actor)
    const evidenceFileId = await uploadSettlementFile(formData.get('file'), actor.id)
    const res = await prisma.$transaction(
      (tx) => recordSettlementPayeePaid(tx, { actor, payeeId: data.payeeId, valueDate: data.valueDate, bankReference: data.bankReference, evidenceFileId }),
      SETTLEMENT_TX_OPTIONS,
    )
    revalidateSettlements(data.caseId)
    return { success: true as const, data: { singleOperator: res.singleOperator } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'recordSettlementPayeePaidAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export async function closeSettlementCaseAction(input: { caseId: string; note?: string | null }) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const id = caseId.parse(input.caseId)
    await prisma.$transaction((tx) => closeSettlementCase(tx, { actor, caseId: id, note: input.note ?? null }), SETTLEMENT_TX_OPTIONS)
    revalidateSettlements(id)
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'closeSettlementCaseAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Members a new case can be opened for (search by name, email or membership number). */
export async function searchMembersForSettlementAction(query: string) {
  try {
    await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const q = z.string().trim().min(2, 'Type at least 2 characters.').max(100).parse(query)
    const members = await prisma.user.findMany({
      where: {
        role: UserRole.USER,
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { membership: { membershipNumber: { contains: q, mode: 'insensitive' } } },
        ],
      },
      select: {
        id: true,
        name: true,
        isActive: true,
        membership: { select: { membershipNumber: true } },
        settlementCases: { where: { status: { not: 'CANCELLED' } }, select: { caseNumber: true } },
      },
      take: 10,
      orderBy: { name: 'asc' },
    })
    return {
      success: true as const,
      data: members.map((m) => ({
        id: m.id,
        name: m.name,
        membershipNumber: m.membership?.membershipNumber ?? null,
        isActive: m.isActive,
        existingCase: m.settlementCases[0]?.caseNumber ?? null,
      })),
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'searchMembersForSettlementAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Banks a payee's account can be in (for the payee form). */
export async function listSettlementBanksAction() {
  try {
    await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const banks = await bankProvider.listBanks()
    return { success: true as const, data: banks.map((b) => ({ code: b.code, name: b.name })) }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'listSettlementBanksAction' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
