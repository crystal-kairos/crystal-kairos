/**
 * P3-07 — one payment-review queue for every member receipt (savings, loans, loan fees, e-ajo,
 * wallet top-ups), built on `PaymentSubmission` and the central payment service (P2-07).
 *
 * - Who may review what: each target type needs its product's review permission
 *   (`SAVINGS_PAYMENTS_REVIEW`, `LOANS_REVIEW`, `EAJO_PAYMENTS_REVIEW`); `TRANSACTIONS_REVIEW`
 *   is the general reviewer for every product (and the only one for wallet top-ups). The
 *   owner may review everything. A receipt that spans products needs all of them.
 * - The queue only lists receipts the viewer may act on, oldest first, with ageing against the
 *   `paymentReviewSlaHours` setting (default 48 h), duplicate warnings, earlier rejected
 *   evidence and what the review shield is doing for the member while it waits.
 */
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationTargetType,
  PaymentSubmissionStatus,
  UserRole,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { AppError } from '@/lib/errors/app-error'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { normaliseBankReference } from '@/lib/domain/bank-reference'
import { formatDateOnly } from '@/lib/domain/dates'

/** The product permission that lets a reviewer confirm/reject a receipt for this target type. */
export const REVIEW_PERMISSION_BY_TARGET: Record<AllocationTargetType, AdminPermission> = {
  SAVINGS: AdminPermission.SAVINGS_PAYMENTS_REVIEW,
  LOAN: AdminPermission.LOANS_REVIEW,
  FEE: AdminPermission.LOANS_REVIEW,
  EAJO: AdminPermission.EAJO_PAYMENTS_REVIEW,
  WALLET: AdminPermission.TRANSACTIONS_REVIEW,
}

/** Every permission that opens the review queue (the queue then narrows to what the viewer may act on). */
export const REVIEW_QUEUE_PERMISSIONS: readonly AdminPermission[] = [
  AdminPermission.TRANSACTIONS_REVIEW,
  AdminPermission.SAVINGS_PAYMENTS_REVIEW,
  AdminPermission.LOANS_REVIEW,
  AdminPermission.EAJO_PAYMENTS_REVIEW,
]

type Actor = Pick<StaffActor, 'id' | 'role' | 'permissions'>

/** Target types this staff member may review. */
export function reviewableTargetTypes(actor: Actor): AllocationTargetType[] {
  if (actor.role === UserRole.OWNER) return Object.keys(REVIEW_PERMISSION_BY_TARGET) as AllocationTargetType[]
  if (actor.role !== UserRole.ADMIN) return []
  const general = hasPermissionInSet(actor.role, actor.permissions, AdminPermission.TRANSACTIONS_REVIEW)
  return (Object.keys(REVIEW_PERMISSION_BY_TARGET) as AllocationTargetType[]).filter(
    (t) => general || hasPermissionInSet(actor.role, actor.permissions, REVIEW_PERMISSION_BY_TARGET[t]),
  )
}

export function canReviewTargets(actor: Actor, targetTypes: readonly AllocationTargetType[]): boolean {
  if (targetTypes.length === 0) return false
  const allowed = new Set(reviewableTargetTypes(actor))
  return targetTypes.every((t) => allowed.has(t))
}

/** Throws FORBIDDEN unless the actor may confirm/reject this submission. */
export async function assertCanReviewSubmission(actor: Actor, submissionId: string, db: typeof prisma = prisma) {
  const submission = await db.paymentSubmission.findUnique({
    where: { id: submissionId },
    select: { id: true, memberId: true, targets: { select: { targetType: true } } },
  })
  if (!submission) throw new AppError('NOT_FOUND', 'Receipt not found.', { statusCode: 404 })
  if (!canReviewTargets(actor, submission.targets.map((t) => t.targetType))) {
    throw new AppError('FORBIDDEN', 'You do not have permission to review this receipt.', { statusCode: 403 })
  }
  return submission
}

export type ReviewProductFilter = 'ALL' | AllocationTargetType

export interface ReviewQueueFilters {
  product?: ReviewProductFilter
  /** Member name, email, membership number, submission number or bank reference. */
  search?: string
  /** Only receipts waiting longer than the review SLA. */
  overdueOnly?: boolean
  page?: number
  pageSize?: number
}

const MAX_PAGE_SIZE = 50

const submissionInclude = {
  member: {
    select: { id: true, name: true, email: true, membership: { select: { membershipNumber: true } } },
  },
  targets: true,
  receivingBankAccount: { select: { bankName: true, accountNumber: true, accountName: true } },
  resubmissionOf: {
    select: { id: true, submissionNumber: true, rejectionReason: true, confirmedAt: true, status: true, resubmissionOfId: true },
  },
} satisfies Prisma.PaymentSubmissionInclude

type SubmissionRow = Prisma.PaymentSubmissionGetPayload<{ include: typeof submissionInclude }>

function whereForQueue(actor: Actor, filters: ReviewQueueFilters, slaCutoff: Date): Prisma.PaymentSubmissionWhereInput {
  const allowed = reviewableTargetTypes(actor)
  const and: Prisma.PaymentSubmissionWhereInput[] = [
    { status: PaymentSubmissionStatus.SUBMITTED },
    // Only receipts the viewer can act on: at least one target, and every target reviewable.
    { targets: { some: {} } },
    { targets: { every: { targetType: { in: allowed } } } },
  ]
  if (filters.product && filters.product !== 'ALL') {
    and.push({ targets: { some: { targetType: filters.product } } })
  }
  if (filters.overdueOnly) and.push({ submittedAt: { lte: slaCutoff } })
  const q = filters.search?.trim()
  if (q) {
    and.push({
      OR: [
        { submissionNumber: { contains: q, mode: 'insensitive' } },
        { bankReference: { contains: q, mode: 'insensitive' } },
        { member: { name: { contains: q, mode: 'insensitive' } } },
        { member: { email: { contains: q, mode: 'insensitive' } } },
        { member: { membership: { membershipNumber: { contains: q, mode: 'insensitive' } } } },
      ],
    })
  }
  return { AND: and }
}

export interface ReviewTargetView {
  targetType: AllocationTargetType
  targetId: string
  productLabel: string
  periodLabel: string | null
  requestedAmount: number
  adminHref: string | null
}

/** Readable labels and admin links for the targets of a page of submissions (batched). */
async function describeTargets(rows: SubmissionRow[], db: typeof prisma): Promise<Map<string, ReviewTargetView>> {
  const targets = rows.flatMap((r) => r.targets)
  const ids = (type: AllocationTargetType) => [...new Set(targets.filter((t) => t.targetType === type).map((t) => t.targetId))]
  const periodIds = (type: AllocationTargetType) =>
    [...new Set(targets.filter((t) => t.targetType === type && t.targetPeriodId).map((t) => t.targetPeriodId!))]

  const [savings, savingsPeriods, loans, instalments, eajoMembers, eajoPeriods, fees] = await Promise.all([
    db.savings.findMany({ where: { id: { in: ids('SAVINGS') } }, select: { id: true, product: { select: { title: true } } } }),
    db.savingsPeriod.findMany({ where: { id: { in: periodIds('SAVINGS') } }, select: { id: true, periodNumber: true, dueDate: true } }),
    db.loan.findMany({ where: { id: { in: ids('LOAN') } }, select: { id: true, purpose: true } }),
    db.loanInstalment.findMany({ where: { id: { in: periodIds('LOAN') } }, select: { id: true, instalmentNumber: true, dueDate: true } }),
    db.eAjoMember.findMany({ where: { id: { in: ids('EAJO') } }, select: { id: true, groupId: true, payoutPosition: true, group: { select: { title: true } } } }),
    db.eAjoContributionPeriod.findMany({ where: { id: { in: periodIds('EAJO') } }, select: { id: true, periodNumber: true, dueDate: true } }),
    db.feeAssessment.findMany({ where: { id: { in: ids('FEE') } }, select: { id: true, feeType: true, targetId: true } }),
  ])
  const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]))
  const sv = byId(savings), sp = byId(savingsPeriods), ln = byId(loans), li = byId(instalments)
  const em = byId(eajoMembers), ep = byId(eajoPeriods), fe = byId(fees)
  const due = (d: Date) => formatDateOnly(d)

  const out = new Map<string, ReviewTargetView>()
  for (const t of targets) {
    let productLabel = t.targetType as string
    let periodLabel: string | null = null
    let adminHref: string | null = null
    if (t.targetType === 'SAVINGS') {
      productLabel = `Savings · ${sv.get(t.targetId)?.product?.title ?? 'plan'}`
      const p = t.targetPeriodId ? sp.get(t.targetPeriodId) : null
      periodLabel = p ? `Period ${p.periodNumber} (due ${due(p.dueDate)})` : null
      adminHref = `/admin/savings/accounts/${t.targetId}`
    } else if (t.targetType === 'LOAN') {
      productLabel = `Loan · ${ln.get(t.targetId)?.purpose ?? 'loan'}`
      const p = t.targetPeriodId ? li.get(t.targetPeriodId) : null
      periodLabel = p ? `Instalment ${p.instalmentNumber} (due ${due(p.dueDate)})` : 'Oldest instalment first'
      adminHref = `/admin/loans/${t.targetId}`
    } else if (t.targetType === 'EAJO') {
      const m = em.get(t.targetId)
      productLabel = `E-ajo · ${m?.group.title ?? 'group'}${m ? ` (slot ${m.payoutPosition})` : ''}`
      const p = t.targetPeriodId ? ep.get(t.targetPeriodId) : null
      periodLabel = p ? `Month ${p.periodNumber} (due ${due(p.dueDate)})` : null
      adminHref = m ? `/admin/eajo/${m.groupId}` : null
    } else if (t.targetType === 'FEE') {
      const f = fe.get(t.targetId)
      productLabel = f?.feeType === 'LOAN_APPLICATION' ? 'Fee · loan application' : 'Fee'
      adminHref = f?.feeType === 'LOAN_APPLICATION' ? `/admin/loans/${f.targetId}` : null
    } else if (t.targetType === 'WALLET') {
      productLabel = 'Wallet top-up'
    }
    out.set(t.id, {
      targetType: t.targetType,
      targetId: t.targetId,
      productLabel,
      periodLabel,
      requestedAmount: Number(t.requestedAmount),
      adminHref,
    })
  }
  return out
}

export interface DuplicateWarning {
  kind: 'FILE' | 'REFERENCE'
  submissionId: string
  submissionNumber: string
  status: PaymentSubmissionStatus
  memberName: string
}

/** Other submissions with the same receipt file, or the same bank reference + amount + paid-on date. */
export async function findDuplicateWarnings(
  submission: Pick<SubmissionRow, 'id' | 'fileHash' | 'bankReference' | 'claimedAmount' | 'paidOn'>,
  db: typeof prisma = prisma,
): Promise<DuplicateWarning[]> {
  const out: DuplicateWarning[] = []
  const select = { id: true, submissionNumber: true, status: true, bankReference: true, member: { select: { name: true } } }
  if (submission.fileHash) {
    const byFile = await db.paymentSubmission.findMany({
      where: { fileHash: submission.fileHash, id: { not: submission.id }, status: { not: PaymentSubmissionStatus.CANCELLED } },
      select,
      take: 5,
    })
    for (const d of byFile) {
      out.push({ kind: 'FILE', submissionId: d.id, submissionNumber: d.submissionNumber, status: d.status, memberName: d.member.name })
    }
  }
  const ref = normaliseBankReference(submission.bankReference)
  if (ref) {
    const sameAmountDay = await db.paymentSubmission.findMany({
      where: {
        id: { not: submission.id },
        claimedAmount: submission.claimedAmount,
        paidOn: submission.paidOn,
        bankReference: { not: null },
        status: { not: PaymentSubmissionStatus.CANCELLED },
      },
      select,
      take: 20,
    })
    for (const d of sameAmountDay) {
      if (normaliseBankReference(d.bankReference) === ref && !out.some((o) => o.submissionId === d.id)) {
        out.push({ kind: 'REFERENCE', submissionId: d.id, submissionNumber: d.submissionNumber, status: d.status, memberName: d.member.name })
      }
    }
  }
  return out
}

/** The chain of earlier rejected receipts this one replaces (newest first). */
async function priorRejections(row: SubmissionRow, db: typeof prisma) {
  const out: { submissionNumber: string; reason: string | null; rejectedAt: string | null }[] = []
  let current = row.resubmissionOf
  let guard = 0
  while (current && guard < 10) {
    if (current.status === PaymentSubmissionStatus.REJECTED) {
      out.push({
        submissionNumber: current.submissionNumber,
        reason: current.rejectionReason,
        rejectedAt: current.confirmedAt ? current.confirmedAt.toISOString() : null,
      })
    }
    current = current.resubmissionOfId
      ? await db.paymentSubmission.findUnique({
          where: { id: current.resubmissionOfId },
          select: { id: true, submissionNumber: true, rejectionReason: true, confirmedAt: true, status: true, resubmissionOfId: true },
        })
      : null
    guard++
  }
  return out
}

function shieldNote(row: SubmissionRow): string | null {
  const shielding = row.targets.some((t) => t.targetType === 'SAVINGS' || t.targetType === 'LOAN' || t.targetType === 'EAJO')
  if (!shielding) return null
  return `While this receipt waits, the member is not charged late penalties or savings forfeiture from ${formatDateOnly(
    row.paidOn,
  )} (the date they say they paid). Rejecting it lifts that protection and charges any missed days; confirming it settles them from the value date.`
}

export interface ReviewQueueItem {
  id: string
  submissionNumber: string
  member: { id: string; name: string; email: string; membershipNumber: string | null }
  purpose: string | null
  claimedAmount: number
  paidOn: string
  bankReference: string | null
  payerAccountName: string | null
  narration: string | null
  receivingAccount: { bankName: string; accountNumber: string; accountName: string } | null
  receiptUrl: string | null
  submittedAt: string
  ageHours: number
  slaBreached: boolean
  targets: ReviewTargetView[]
  duplicates: DuplicateWarning[]
  priorRejections: { submissionNumber: string; reason: string | null; rejectedAt: string | null }[]
  shieldNote: string | null
}

async function toQueueItem(row: SubmissionRow, labels: Map<string, ReviewTargetView>, now: Date, slaHours: number, db: typeof prisma): Promise<ReviewQueueItem> {
  const ageHours = Math.max(0, (now.getTime() - row.submittedAt.getTime()) / 3_600_000)
  const [duplicates, rejections] = await Promise.all([findDuplicateWarnings(row, db), priorRejections(row, db)])
  return {
    id: row.id,
    submissionNumber: row.submissionNumber,
    member: {
      id: row.member.id,
      name: row.member.name,
      email: row.member.email,
      membershipNumber: row.member.membership?.membershipNumber ?? null,
    },
    purpose: row.purpose,
    claimedAmount: Number(row.claimedAmount),
    paidOn: formatDateOnly(row.paidOn),
    bankReference: row.bankReference,
    payerAccountName: row.payerAccountName,
    narration: row.narration,
    receivingAccount: row.receivingBankAccount,
    receiptUrl: row.receiptFileId ? `/api/files/${row.receiptFileId}` : null,
    submittedAt: row.submittedAt.toISOString(),
    ageHours: Math.round(ageHours * 10) / 10,
    slaBreached: ageHours >= slaHours,
    targets: row.targets.map((t) => labels.get(t.id)!).filter(Boolean),
    duplicates,
    priorRejections: rejections,
    shieldNote: shieldNote(row),
  }
}

/** A page of receipts waiting for review that this staff member may act on, oldest first. */
export async function listPaymentReviewQueue(
  actor: Actor,
  filters: ReviewQueueFilters = {},
  opts: { now?: Date; db?: typeof prisma } = {},
) {
  const db = opts.db ?? prisma
  const now = opts.now ?? new Date()
  const slaHours = await getSocietySetting('paymentReviewSlaHours')
  const slaCutoff = new Date(now.getTime() - slaHours * 3_600_000)
  const page = Math.max(1, Math.floor(filters.page ?? 1))
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(filters.pageSize ?? 20)))
  const where = whereForQueue(actor, filters, slaCutoff)

  const allowedWhere = whereForQueue(actor, {}, slaCutoff)
  const reviewable = reviewableTargetTypes(actor)
  const [total, rows, overdueCount, perProduct, totalWaiting] = await Promise.all([
    db.paymentSubmission.count({ where }),
    db.paymentSubmission.findMany({
      where,
      include: submissionInclude,
      orderBy: [{ submittedAt: 'asc' }, { submissionNumber: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.paymentSubmission.count({ where: { AND: [allowedWhere, { submittedAt: { lte: slaCutoff } }] } }),
    Promise.all(
      reviewable.map((t) =>
        db.paymentSubmission.count({ where: { AND: [allowedWhere, { targets: { some: { targetType: t } } }] } }),
      ),
    ),
    db.paymentSubmission.count({ where: allowedWhere }),
  ])
  const labels = await describeTargets(rows, db)
  // Per-row duplicate/rejection lookups run concurrently (bounded by the page size), not one after another (P5-03).
  const items = await Promise.all(rows.map((row) => toQueueItem(row, labels, now, slaHours, db)))

  return {
    items,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    slaHours,
    overdueCount,
    /** All receipts this viewer may review, ignoring filters. */
    totalWaiting,
    countsByProduct: Object.fromEntries(reviewable.map((t, i) => [t, perProduct[i]])) as Partial<Record<AllocationTargetType, number>>,
    reviewableProducts: reviewable,
  }
}

/** One receipt with everything a reviewer needs (any status, so history stays viewable). */
export async function getPaymentReviewItem(actor: Actor, submissionId: string, opts: { now?: Date; db?: typeof prisma } = {}) {
  const db = opts.db ?? prisma
  await assertCanReviewSubmission(actor, submissionId, db)
  const row = await db.paymentSubmission.findUniqueOrThrow({ where: { id: submissionId }, include: submissionInclude })
  const slaHours = await getSocietySetting('paymentReviewSlaHours')
  const labels = await describeTargets([row], db)
  const item = await toQueueItem(row, labels, opts.now ?? new Date(), slaHours, db)
  return {
    ...item,
    status: row.status,
    rejectionReason: row.rejectionReason,
    valueDate: row.valueDate ? formatDateOnly(row.valueDate) : null,
  }
}

/**
 * Receipts confirmed recently (newest first) that this staff member could review — the place to
 * correct a value date after confirmation (P3-07, OQ-11).
 */
export async function listRecentlyConfirmed(
  actor: Actor,
  filters: { search?: string; page?: number; pageSize?: number } = {},
  db: typeof prisma = prisma,
) {
  const allowed = reviewableTargetTypes(actor)
  const page = Math.max(1, Math.floor(filters.page ?? 1))
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(filters.pageSize ?? 20)))
  const q = filters.search?.trim()
  const where: Prisma.PaymentSubmissionWhereInput = {
    AND: [
      { status: PaymentSubmissionStatus.CONFIRMED },
      // Always set on confirmation; lets the confirmedAt index serve "newest first" (P5-03).
      { confirmedAt: { not: null } },
      { payment: { isNot: null } },
      { targets: { some: {} } },
      // Only restrict by product when this reviewer cannot review every product: the "every"
      // filter is an anti-join over all targets (P5-03).
      ...(allowed.length < Object.keys(REVIEW_PERMISSION_BY_TARGET).length
        ? [{ targets: { every: { targetType: { in: allowed } } } }]
        : []),
      ...(q
        ? [
            {
              OR: [
                { submissionNumber: { contains: q, mode: 'insensitive' as const } },
                { bankReference: { contains: q, mode: 'insensitive' as const } },
                { member: { name: { contains: q, mode: 'insensitive' as const } } },
                { member: { membership: { membershipNumber: { contains: q, mode: 'insensitive' as const } } } },
              ],
            },
          ]
        : []),
    ],
  }
  const [total, rows] = await Promise.all([
    db.paymentSubmission.count({ where }),
    db.paymentSubmission.findMany({
      where,
      include: {
        ...submissionInclude,
        payment: { select: { id: true, paymentNumber: true, valueDate: true, status: true, totalConfirmedAmount: true } },
        confirmedBy: { select: { name: true } },
      },
      orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ])
  const labels = await describeTargets(rows, db)
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    items: rows.map((r) => ({
      submissionId: r.id,
      submissionNumber: r.submissionNumber,
      member: { id: r.member.id, name: r.member.name, membershipNumber: r.member.membership?.membershipNumber ?? null },
      paidOn: formatDateOnly(r.paidOn),
      confirmedAt: r.confirmedAt ? r.confirmedAt.toISOString() : null,
      confirmedByName: r.confirmedBy?.name ?? null,
      payment: r.payment
        ? {
            id: r.payment.id,
            paymentNumber: r.payment.paymentNumber,
            valueDate: formatDateOnly(r.payment.valueDate),
            status: r.payment.status,
            amount: Number(r.payment.totalConfirmedAmount),
          }
        : null,
      targets: r.targets.map((t) => labels.get(t.id)!).filter(Boolean),
      receiptUrl: r.receiptFileId ? `/api/files/${r.receiptFileId}` : null,
    })),
  }
}
