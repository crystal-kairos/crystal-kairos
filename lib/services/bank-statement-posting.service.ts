import { Prisma } from '@/generated/prisma/client'
import {
  BankReconciliationStatus,
  BankStatementPostingKind,
  BankStatementPostingStatus,
  LedgerAccountType,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { normaliseBankReference } from '@/lib/domain/bank-reference'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { lockSequence } from '@/lib/db/sequence'
import { transition } from '@/lib/db/concurrency'
import type { StaffActor } from '@/lib/authz/guards'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { postJournalEntry, reverseJournalEntry } from '@/lib/services/ledger.service'
import {
  bindEvidence,
  claimEvidence,
  parseAmount,
  parseDate,
  requireReason,
  requireText,
} from '@/lib/services/reconciliation.service'

/*
 * Bank charges and bank interest (P3-10B follow-up, owner decision OQ-30).
 *
 *   PENDING_APPROVAL ──approve (OWNER, step-up)──▶ POSTED ──reverse (OWNER, step-up)──▶ REVERSED
 *                    ──reject (OWNER)────────────▶ REJECTED
 *                    ──cancel (requester/OWNER)──▶ CANCELLED
 *
 * Staff with RECONCILIATION_MANAGE draft an item they see on the bank statement but not in the
 * ledger (charges, stamp duty, SMS/VAT fees, or interest the bank paid). Nothing is posted until the
 * OWNER approves it:
 *   BANK_CHARGE    Dr BANK_CHARGES_EXPENSE / Cr COOPERATIVE_CASH
 *   BANK_INTEREST  Dr COOPERATIVE_CASH     / Cr BANK_INTEREST_INCOME
 * dated on the statement date (journal key `bank-statement-posting:{id}`), so the entry shows in the
 * reconciliation cash list and can be ticked. A posted item is corrected only by the OWNER reversing
 * it (reversing entry dated the reversal day, key `bank-statement-posting-reversal:{id}`).
 *
 * ASSUMPTION A-21: items dated on or before the latest RECONCILED statement date are refused
 * (that reconciliation is final); date such an item in the open period instead.
 */

type Tx = Prisma.TransactionClient
type Db = Tx | typeof prisma

export const BANK_POSTING_KIND_LABEL: Record<BankStatementPostingKind, string> = {
  BANK_CHARGE: 'Bank charge',
  BANK_INTEREST: 'Bank interest',
}

async function lockPosting(tx: Tx, postingId: string) {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== 'function') return
  const key = `bank-statement-posting:${postingId}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

async function loadPosting(tx: Tx, postingId: string, expected: BankStatementPostingStatus) {
  await lockPosting(tx, postingId)
  const posting = await tx.bankStatementPosting.findUnique({ where: { id: postingId } })
  if (!posting) throw new AppError('NOT_FOUND', 'Bank posting not found.', { statusCode: 404 })
  if (posting.status !== expected) {
    throw new AppError(
      'STALE_STATE',
      `${posting.postingNumber} is already ${posting.status.toLowerCase().replace('_', ' ')}. Refresh the page.`,
      { statusCode: 409 },
    )
  }
  return posting
}

function assertOwner(actor: StaffActor) {
  if (actor.role !== UserRole.OWNER) {
    throw new AppError('FORBIDDEN', 'Only the owner can approve, reject or reverse bank postings.', { statusCode: 403 })
  }
}

/** The latest statement date that is marked RECONCILED (final), or null. */
export async function latestReconciledDate(db: Db): Promise<Date | null> {
  const rec = await db.bankReconciliation.findFirst({
    where: { status: BankReconciliationStatus.RECONCILED },
    orderBy: { asOfDate: 'desc' },
    select: { asOfDate: true },
  })
  return rec?.asOfDate ?? null
}

/** ASSUMPTION A-21: no postings into a period that is already reconciled. */
async function assertPeriodOpen(db: Db, date: Date, field = 'valueDate') {
  const closed = await latestReconciledDate(db)
  if (closed && date.getTime() <= closed.getTime()) {
    const closedOn = formatDateOnly(closed)
    throw new AppError(
      'PERIOD_RECONCILED',
      `The statement up to ${closedOn} is already reconciled. Date this item after ${closedOn}.`,
      { statusCode: 409, fieldErrors: { [field]: [`Must be after ${closedOn}`] } },
    )
  }
}

function journalLines(kind: BankStatementPostingKind, amount: Prisma.Decimal, postingId: string) {
  const ref = { accountRefType: 'BANK_STATEMENT_POSTING', accountRefId: postingId }
  return kind === BankStatementPostingKind.BANK_CHARGE
    ? [
        { accountType: LedgerAccountType.BANK_CHARGES_EXPENSE, debit: amount, credit: 0, ...ref },
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 0, credit: amount },
      ]
    : [
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
        { accountType: LedgerAccountType.BANK_INTEREST_INCOME, debit: 0, credit: amount, ...ref },
      ]
}

// ---------------------------------------------------------------------------------------------
// draft
// ---------------------------------------------------------------------------------------------

export interface DraftBankStatementPostingParams {
  actor: StaffActor
  kind: BankStatementPostingKind
  amount: Prisma.Decimal | number | string
  valueDate: Date | string
  statementNarration: string
  bankReference?: string | null
  evidenceFileId: string
  reason: string
  idempotencyKey: string
  today?: string
}

/** Staff draft a statement-only item; nothing is posted until the OWNER approves it. */
export async function draftBankStatementPosting(tx: Tx, params: DraftBankStatementPostingParams) {
  const today = params.today ?? lagosToday()
  if (!Object.values(BankStatementPostingKind).includes(params.kind)) {
    throw new AppError('VALIDATION_ERROR', 'Choose bank charge or bank interest.', {
      statusCode: 422,
      fieldErrors: { kind: ['Invalid kind'] },
    })
  }
  const amount = parseAmount(params.amount)
  const valueDate = parseDate(params.valueDate, 'valueDate', today)
  const statementNarration = requireText(params.statementNarration, 'statementNarration', 'The statement narration')
  const bankReference = params.bankReference?.trim() || null
  const reason = requireReason(params.reason)
  const idempotencyKey = requireText(params.idempotencyKey, 'idempotencyKey', 'The request key')

  await lockSequence(tx, 'BSP') // also serialises the duplicate check below
  const existing = await tx.bankStatementPosting.findUnique({ where: { idempotencyKey } })
  if (existing) {
    if (!existing.amount.eq(amount) || existing.kind !== params.kind || existing.requestedById !== params.actor.id) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'This request was already used for a different item.', { statusCode: 409 })
    }
    return { posting: existing, isReplay: true }
  }

  await assertPeriodOpen(tx, valueDate)

  // Same statement line twice: only detectable when the bank gave a reference (identical
  // charges with the same narration on one day are common, e.g. one fee per transfer).
  const ref = normaliseBankReference(bankReference)
  if (ref) {
    const candidates = await tx.bankStatementPosting.findMany({
      where: {
        kind: params.kind,
        amount,
        valueDate,
        bankReference: { not: null },
        status: { in: [BankStatementPostingStatus.PENDING_APPROVAL, BankStatementPostingStatus.POSTED] },
      },
      select: { postingNumber: true, bankReference: true },
    })
    const dup = candidates.find((c) => normaliseBankReference(c.bankReference) === ref)
    if (dup) {
      throw new AppError('DUPLICATE_POSTING', `This statement line is already ${dup.postingNumber}.`, { statusCode: 409 })
    }
  }

  await claimEvidence(tx, params.evidenceFileId, params.actor.id, 'evidenceFileId')

  const last = await tx.bankStatementPosting.findFirst({ orderBy: { postingNumber: 'desc' }, select: { postingNumber: true } })
  const postingNumber = formatSequentialNumber('BSP', nextSequenceAfter(last?.postingNumber))

  const posting = await tx.bankStatementPosting.create({
    data: {
      postingNumber,
      kind: params.kind,
      amount,
      valueDate,
      statementNarration,
      bankReference,
      evidenceFileId: params.evidenceFileId,
      reason,
      requestedById: params.actor.id,
      idempotencyKey,
    },
  })
  await bindEvidence(tx, params.evidenceFileId, 'BANK_STATEMENT_POSTING', posting.id)

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_POSTING_DRAFTED,
      entityType: 'BankStatementPosting',
      entityId: posting.id,
      outcome: AuditOutcome.SUCCESS,
      afterState: { status: posting.status },
      metadata: {
        postingNumber,
        kind: params.kind,
        amount: amount.toFixed(2),
        valueDate: formatDateOnly(valueDate),
        bankReference,
        reason,
      },
    },
    tx,
  )
  return { posting, isReplay: false }
}

// ---------------------------------------------------------------------------------------------
// owner decision
// ---------------------------------------------------------------------------------------------

/** OWNER approves a draft: posts the journal entry on the statement date. Step-up is checked by the action. */
export async function approveBankStatementPosting(tx: Tx, params: { actor: StaffActor; postingId: string; note?: string | null }) {
  assertOwner(params.actor)
  const posting = await loadPosting(tx, params.postingId, BankStatementPostingStatus.PENDING_APPROVAL)
  await assertPeriodOpen(tx, posting.valueDate)

  const label = BANK_POSTING_KIND_LABEL[posting.kind]
  const entry = await postJournalEntry(tx, {
    sourceType: posting.kind,
    sourceId: posting.id,
    idempotencyKey: `bank-statement-posting:${posting.id}`,
    description: `${label} ${posting.postingNumber}: ${posting.statementNarration}`.slice(0, 500),
    effectiveDate: posting.valueDate,
    postedById: params.actor.id,
    reason: posting.reason,
    lines: journalLines(posting.kind, posting.amount, posting.id),
  })

  const note = params.note?.trim() || null
  await transition(
    tx.bankStatementPosting,
    posting.id,
    BankStatementPostingStatus.PENDING_APPROVAL,
    {
      status: BankStatementPostingStatus.POSTED,
      decidedById: params.actor.id,
      decidedAt: new Date(),
      decisionNote: note,
      journalEntryId: entry.id,
    },
    'This item was already decided. Refresh the page.',
  )

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_POSTING_APPROVED,
      entityType: 'BankStatementPosting',
      entityId: posting.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: BankStatementPostingStatus.PENDING_APPROVAL },
      afterState: { status: BankStatementPostingStatus.POSTED },
      metadata: {
        postingNumber: posting.postingNumber,
        kind: posting.kind,
        amount: posting.amount.toFixed(2),
        valueDate: formatDateOnly(posting.valueDate),
        journalEntryId: entry.id,
        requestedById: posting.requestedById,
        ownDraft: posting.requestedById === params.actor.id,
        note,
      },
    },
    tx,
  )
  return tx.bankStatementPosting.findUniqueOrThrow({ where: { id: posting.id } })
}

/** OWNER rejects a draft (reason required); nothing is posted. */
export async function rejectBankStatementPosting(tx: Tx, params: { actor: StaffActor; postingId: string; reason: string }) {
  assertOwner(params.actor)
  const reason = requireReason(params.reason)
  const posting = await loadPosting(tx, params.postingId, BankStatementPostingStatus.PENDING_APPROVAL)
  await transition(
    tx.bankStatementPosting,
    posting.id,
    BankStatementPostingStatus.PENDING_APPROVAL,
    { status: BankStatementPostingStatus.REJECTED, decidedById: params.actor.id, decidedAt: new Date(), decisionNote: reason },
    'This item was already decided. Refresh the page.',
  )
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_POSTING_REJECTED,
      entityType: 'BankStatementPosting',
      entityId: posting.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: BankStatementPostingStatus.PENDING_APPROVAL },
      afterState: { status: BankStatementPostingStatus.REJECTED },
      metadata: { postingNumber: posting.postingNumber, amount: posting.amount.toFixed(2), reason },
    },
    tx,
  )
  return tx.bankStatementPosting.findUniqueOrThrow({ where: { id: posting.id } })
}

/** The member of staff who drafted it (or the OWNER) withdraws a draft. */
export async function cancelBankStatementPosting(tx: Tx, params: { actor: StaffActor; postingId: string; reason?: string | null }) {
  const posting = await loadPosting(tx, params.postingId, BankStatementPostingStatus.PENDING_APPROVAL)
  if (posting.requestedById !== params.actor.id && params.actor.role !== UserRole.OWNER) {
    throw new AppError('FORBIDDEN', 'Only the person who drafted this item, or the owner, can cancel it.', { statusCode: 403 })
  }
  const reason = params.reason?.trim() || null
  await transition(
    tx.bankStatementPosting,
    posting.id,
    BankStatementPostingStatus.PENDING_APPROVAL,
    { status: BankStatementPostingStatus.CANCELLED, decidedById: params.actor.id, decidedAt: new Date(), decisionNote: reason },
    'This item was already decided. Refresh the page.',
  )
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_POSTING_CANCELLED,
      entityType: 'BankStatementPosting',
      entityId: posting.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: BankStatementPostingStatus.PENDING_APPROVAL },
      afterState: { status: BankStatementPostingStatus.CANCELLED },
      metadata: { postingNumber: posting.postingNumber, reason },
    },
    tx,
  )
  return tx.bankStatementPosting.findUniqueOrThrow({ where: { id: posting.id } })
}

/** OWNER reverses a posted item (a mistake); the reversing entry is dated the reversal day. Step-up in the action. */
export async function reverseBankStatementPosting(
  tx: Tx,
  params: { actor: StaffActor; postingId: string; reason: string; today?: string },
) {
  assertOwner(params.actor)
  const reason = requireReason(params.reason)
  const today = parseDateOnly(params.today ?? lagosToday())
  const posting = await loadPosting(tx, params.postingId, BankStatementPostingStatus.POSTED)
  if (!posting.journalEntryId) throw new AppError('STALE_STATE', 'This item has no journal entry.', { statusCode: 409 })
  await assertPeriodOpen(tx, today, 'reason')

  const reversal = await reverseJournalEntry(tx, {
    originalJournalEntryId: posting.journalEntryId,
    idempotencyKey: `bank-statement-posting-reversal:${posting.id}`,
    reason,
    postedById: params.actor.id,
    effectiveDate: today,
  })
  await transition(
    tx.bankStatementPosting,
    posting.id,
    BankStatementPostingStatus.POSTED,
    {
      status: BankStatementPostingStatus.REVERSED,
      reversedById: params.actor.id,
      reversedAt: new Date(),
      reversalReason: reason,
      reversalJournalEntryId: reversal.id,
    },
    'This item was already reversed. Refresh the page.',
  )
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.BANK_POSTING_REVERSED,
      entityType: 'BankStatementPosting',
      entityId: posting.id,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { status: BankStatementPostingStatus.POSTED },
      afterState: { status: BankStatementPostingStatus.REVERSED },
      metadata: {
        postingNumber: posting.postingNumber,
        amount: posting.amount.toFixed(2),
        journalEntryId: posting.journalEntryId,
        reversalJournalEntryId: reversal.id,
        reason,
      },
    },
    tx,
  )
  return tx.bankStatementPosting.findUniqueOrThrow({ where: { id: posting.id } })
}

// ---------------------------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------------------------

export interface BankPostingView {
  id: string
  postingNumber: string
  kind: BankStatementPostingKind
  kindLabel: string
  amount: string
  valueDate: string
  statementNarration: string
  bankReference: string | null
  evidenceFileId: string
  reason: string
  status: BankStatementPostingStatus
  requestedById: string
  requestedBy: string | null
  requestedAt: string
  decidedBy: string | null
  decidedAt: string | null
  decisionNote: string | null
  reversedBy: string | null
  reversedAt: string | null
  reversalReason: string | null
}

const postingInclude = {
  requestedBy: { select: { name: true } },
  decidedBy: { select: { name: true } },
  reversedBy: { select: { name: true } },
} as const

type PostingRow = Prisma.BankStatementPostingGetPayload<{ include: typeof postingInclude }>

function toView(p: PostingRow): BankPostingView {
  return {
    id: p.id,
    postingNumber: p.postingNumber,
    kind: p.kind,
    kindLabel: BANK_POSTING_KIND_LABEL[p.kind],
    amount: p.amount.toFixed(2),
    valueDate: formatDateOnly(p.valueDate),
    statementNarration: p.statementNarration,
    bankReference: p.bankReference,
    evidenceFileId: p.evidenceFileId,
    reason: p.reason,
    status: p.status,
    requestedById: p.requestedById,
    requestedBy: p.requestedBy?.name ?? null,
    requestedAt: p.requestedAt.toISOString(),
    decidedBy: p.decidedBy?.name ?? null,
    decidedAt: p.decidedAt?.toISOString() ?? null,
    decisionNote: p.decisionNote,
    reversedBy: p.reversedBy?.name ?? null,
    reversedAt: p.reversedAt?.toISOString() ?? null,
    reversalReason: p.reversalReason,
  }
}

export async function listBankStatementPostings(
  db: Db,
  filter: { status?: BankStatementPostingStatus | null; from?: Date | string | null; to?: Date | string | null; take?: number } = {},
): Promise<BankPostingView[]> {
  const valueDate: Prisma.DateTimeFilter = {}
  if (filter.from) valueDate.gte = parseDateOnly(filter.from)
  if (filter.to) valueDate.lte = parseDateOnly(filter.to)
  const rows = await db.bankStatementPosting.findMany({
    where: {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.from || filter.to ? { valueDate } : {}),
    },
    orderBy: [{ valueDate: 'desc' }, { postingNumber: 'desc' }],
    take: Math.min(filter.take ?? 200, 500),
    include: postingInclude,
  })
  return rows.map(toView)
}

export async function getPendingBankPostingSummary(db: Db = prisma) {
  const agg = await db.bankStatementPosting.aggregate({
    where: { status: BankStatementPostingStatus.PENDING_APPROVAL },
    _count: { _all: true },
    _min: { requestedAt: true },
  })
  return { count: agg._count._all, oldestRequestedAt: agg._min.requestedAt?.toISOString() ?? null }
}
