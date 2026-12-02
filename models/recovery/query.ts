'use server'

/**
 * Recovery-case read models (P3-06B). Staff queue/detail need one of the recovery permissions;
 * members see only notices about their own obligations or the ones they guarantee.
 * Money leaves as strings (no floating point at the boundary).
 */
import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  AllocationTargetType,
  PaymentSubmissionStatus,
  RecoveryCaseStatus,
  RecoveryObligationType,
  UserRole,
} from '@/generated/prisma/enums'
import {
  requireAnyPermission,
  requireMemberOrStaffWithPermission,
} from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { diffDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { RECOVERY_OPEN_STATUSES } from '@/lib/domain/recovery'
import { loadRecoveryObligation } from '@/lib/services/recovery-obligation.service'
import { previewExecution, type RecoveryPreview } from '@/lib/services/recovery.service'
import type { RecoveryWaterfallPlan } from '@/lib/domain/recovery'

const RECOVERY_VIEW_PERMISSIONS = [
  AdminPermission.RECOVERY_MANAGE,
  AdminPermission.RECOVERY_EXECUTE,
  AdminPermission.PENALTY_WAIVE,
] as const

function fail(error: unknown, actionName: string) {
  const err = toActionErrorResult(error, { actionName })
  return { success: false as const, error: err.error, code: err.code, correlationId: err.correlationId }
}

async function describeCases(
  cases: Array<{
    id: string
    obligationType: RecoveryObligationType
    obligationId: string
    loanId: string | null
    eajoMemberId: string | null
  }>,
) {
  const eajoIds = cases.map((c) => c.eajoMemberId).filter((x): x is string => Boolean(x))
  const eajoMembers = eajoIds.length
    ? await prisma.eAjoMember.findMany({
        where: { id: { in: eajoIds } },
        select: { id: true, groupId: true, group: { select: { title: true } } },
      })
    : []
  const eajoMap = new Map(eajoMembers.map((m) => [m.id, m]))
  const result = new Map<string, { label: string; productHref: string | null; outstanding: string; sequence: number }>()
  for (const c of cases) {
    const o = await loadRecoveryObligation(prisma, c.obligationType, c.obligationId)
    const seq = o?.sequenceNumber ?? 0
    if (c.obligationType === RecoveryObligationType.LOAN_INSTALMENT) {
      result.set(c.id, {
        label: `Loan instalment ${seq}`,
        productHref: c.loanId ? `/admin/loans/${c.loanId}` : null,
        outstanding: o ? o.outstanding.toFixed(2) : "0.00",
        sequence: seq,
      })
    } else {
      const m = c.eajoMemberId ? eajoMap.get(c.eajoMemberId) : undefined
      result.set(c.id, {
        label: `E-ajo contribution ${seq}${m?.group?.title ? ` (${m.group.title})` : ''}`,
        productHref: m ? `/admin/eajo/${m.groupId}` : null,
        outstanding: o ? o.outstanding.toFixed(2) : "0.00",
        sequence: seq,
      })
    }
  }
  return result
}

export interface RecoveryCaseListRow {
  id: string
  status: RecoveryCaseStatus
  obligationType: RecoveryObligationType
  label: string
  productHref: string | null
  borrowerId: string
  borrowerName: string
  guarantorName: string | null
  dueDate: string
  daysPastDue: number
  outstanding: string
  openedAt: string
  noticeDeadline: string | null
  holdReason: string | null
  executionAttempts: number
  totalRecovered: string
}

/** Staff queue of recovery cases by status and age (oldest due date first). */
export async function listRecoveryCasesQuery(filter: { status?: RecoveryCaseStatus | 'OPEN' | 'CLOSED' | 'ALL' } = {}) {
  try {
    await requireAnyPermission([...RECOVERY_VIEW_PERMISSIONS])
    const status = filter.status ?? 'OPEN'
    const where =
      status === 'ALL'
        ? {}
        : status === 'OPEN'
          ? { status: { in: [...RECOVERY_OPEN_STATUSES] } }
          : status === 'CLOSED'
            ? { status: { notIn: [...RECOVERY_OPEN_STATUSES] } }
            : { status }
    const cases = await prisma.recoveryCase.findMany({
      where,
      orderBy: [{ dueDate: 'asc' }, { openedAt: 'asc' }],
      take: 200,
      include: {
        borrower: { select: { name: true } },
        guarantor: { select: { name: true } },
      },
    })
    const counts = await prisma.recoveryCase.groupBy({ by: ['status'], _count: { _all: true } })
    const described = await describeCases(cases)
    const today = lagosToday()
    const rows: RecoveryCaseListRow[] = cases.map((c) => {
      const d = described.get(c.id)
      return {
        id: c.id,
        status: c.status,
        obligationType: c.obligationType,
        label: d?.label ?? '',
        productHref: d?.productHref ?? null,
        borrowerId: c.borrowerId,
        borrowerName: c.borrower.name,
        guarantorName: c.guarantor?.name ?? null,
        dueDate: formatDateOnly(c.dueDate),
        daysPastDue: Math.max(0, diffDays(c.dueDate, today)),
        outstanding: d?.outstanding ?? '0',
        openedAt: c.openedAt.toISOString(),
        noticeDeadline: c.noticeDeadline ? formatDateOnly(c.noticeDeadline) : null,
        holdReason: c.holdReason,
        executionAttempts: c.executionAttempts,
        totalRecovered: c.totalRecovered.toFixed(2),
      }
    })
    return {
      success: true as const,
      data: {
        rows,
        counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) as Partial<Record<RecoveryCaseStatus, number>>,
      },
    }
  } catch (error) {
    return fail(error, 'listRecoveryCasesQuery')
  }
}

function serializePlan(p: RecoveryWaterfallPlan) {
  return {
    totalDue: p.totalDue.toFixed(2),
    wallet: p.wallet.toFixed(2),
    ownSavings: p.ownSavings.toFixed(2),
    guarantor: p.guarantor.toFixed(2),
    total: p.total.toFixed(2),
    applied: {
      penalty: p.applied.penalty.toFixed(2),
      interest: p.applied.interest.toFixed(2),
      principal: p.applied.principal.toFixed(2),
    },
    residualTotal: p.residualTotal.toFixed(2),
    guarantorStagePotential: p.guarantorStagePotential.toFixed(2),
  }
}

export type SerializedWaterfallPlan = ReturnType<typeof serializePlan>

function serializePreview(p: RecoveryPreview) {
  return {
    asOf: p.asOf,
    nextAttemptNumber: p.nextAttemptNumber,
    due: {
      penalty: p.obligation.due.penalty.toFixed(2),
      interest: p.obligation.due.interest.toFixed(2),
      principal: p.obligation.due.principal.toFixed(2),
      total: p.obligation.outstanding.toFixed(2),
    },
    availability: {
      walletAvailable: p.availability.walletAvailable.toFixed(2),
      ownSavingsAvailable: p.availability.ownSavingsAvailable.toFixed(2),
      ownSavingsNote: p.availability.ownSavingsNote,
      guarantorName: p.availability.guarantorName,
      reservedAmount: p.availability.reservedAmount.toFixed(2),
      guarantorAvailable: p.availability.guarantorAvailable.toFixed(2),
      guarantorNote: p.availability.guarantorNote,
    },
    withoutGuarantor: serializePlan(p.withoutGuarantor),
    withGuarantor: serializePlan(p.withGuarantor),
  }
}

export type SerializedRecoveryPreview = ReturnType<typeof serializePreview>

/** Full case detail for the admin case screen, with the actions the viewer may take. */
export async function getRecoveryCaseQuery(caseId: string) {
  try {
    const staff = await requireAnyPermission([...RECOVERY_VIEW_PERMISSIONS])
    const c = await prisma.recoveryCase.findUnique({
      where: { id: caseId },
      include: {
        borrower: { select: { id: true, name: true } },
        guarantor: { select: { id: true, name: true } },
        actions: {
          orderBy: { createdAt: 'asc' },
          include: { actor: { select: { name: true, role: true } } },
        },
      },
    })
    if (!c) return { success: false as const, error: 'Recovery case not found.', code: 'NOT_FOUND' }

    const obligation = await loadRecoveryObligation(prisma, c.obligationType, c.obligationId)
    const described = (await describeCases([c])).get(c.id)
    const targetType = c.loanId ? AllocationTargetType.LOAN : AllocationTargetType.EAJO
    const targetId = (c.loanId ?? c.eajoMemberId) as string

    const allocations = await prisma.paymentAllocation.findMany({
      where: { targetType, targetId, periodId: c.obligationId },
      orderBy: { createdAt: 'asc' },
      include: { payment: { select: { paymentNumber: true, source: true, valueDate: true, status: true } } },
    })
    const inReview = await prisma.submissionTarget.findMany({
      where: {
        targetType,
        targetId,
        OR: [{ targetPeriodId: null }, { targetPeriodId: c.obligationId }],
        submission: { status: PaymentSubmissionStatus.SUBMITTED },
      },
      include: { submission: { select: { submissionNumber: true, claimedAmount: true, paidOn: true, submittedAt: true } } },
    })
    const reservation = c.guaranteeReservationId
      ? await prisma.guaranteeReservation.findUnique({
          where: { id: c.guaranteeReservationId },
          select: { reservedAmount: true, consentedAmount: true, state: true },
        })
      : null

    const guarantorFundings = await prisma.recoveryFunding.findMany({
      where: { caseId: c.id, source: 'GUARANTOR_SAVINGS' },
      orderBy: { createdAt: 'asc' },
      include: { payer: { select: { name: true } }, action: { select: { id: true, attemptNumber: true, createdAt: true } } },
    })
    const guarantorUsage = new Map<string, { id: string; attemptNumber: number | null; usedOn: string; guarantorName: string; amount: number; reversed: boolean }>()
    for (const f of guarantorFundings) {
      const row = guarantorUsage.get(f.action.id) ?? {
        id: f.action.id,
        attemptNumber: f.action.attemptNumber,
        usedOn: formatDateOnly(f.action.createdAt),
        guarantorName: f.payer.name,
        amount: 0,
        reversed: Boolean(f.reversedAt),
      }
      row.amount += Number(f.amount)
      guarantorUsage.set(f.action.id, row)
    }

    const isOpen = RECOVERY_OPEN_STATUSES.includes(c.status)
    let preview: SerializedRecoveryPreview | null = null
    let previewError: string | null = null
    if (isOpen && obligation && obligation.outstanding.gt(0)) {
      try {
        preview = serializePreview(await previewExecution({ caseId: c.id }))
      } catch (e) {
        previewError = (e as Error).message
      }
    }

    const can = (p: AdminPermission) => hasPermissionInSet(staff.role, staff.permissions, p)
    return {
      success: true as const,
      data: {
        id: c.id,
        status: c.status,
        statusBeforeHold: c.statusBeforeHold,
        obligationType: c.obligationType,
        label: described?.label ?? '',
        productHref: described?.productHref ?? null,
        borrower: c.borrower,
        guarantor: c.guarantor,
        reservation: reservation
          ? {
              reservedAmount: reservation.reservedAmount.toFixed(2),
              consentedAmount: reservation.consentedAmount.toFixed(2),
              state: reservation.state,
            }
          : null,
        dueDate: formatDateOnly(c.dueDate),
        daysPastDue: Math.max(0, diffDays(c.dueDate, lagosToday())),
        due: obligation
          ? {
              penalty: obligation.due.penalty.toFixed(2),
              interest: obligation.due.interest.toFixed(2),
              principal: obligation.due.principal.toFixed(2),
              total: obligation.outstanding.toFixed(2),
            }
          : null,
        inReview: inReview.map((t) => ({
          submissionNumber: t.submission.submissionNumber,
          claimedAmount: t.submission.claimedAmount.toFixed(2),
          paidOn: formatDateOnly(t.submission.paidOn),
          submittedAt: t.submission.submittedAt.toISOString(),
        })),
        payments: allocations.map((a) => ({
          id: a.id,
          paymentNumber: a.payment.paymentNumber,
          source: a.payment.source,
          valueDate: formatDateOnly(a.payment.valueDate),
          componentType: a.componentType,
          amount: a.amount.toFixed(2),
          status: a.status,
        })),
        notice: {
          issuedAt: c.noticeIssuedAt?.toISOString() ?? null,
          deadline: c.noticeDeadline ? formatDateOnly(c.noticeDeadline) : null,
          amountDue: c.amountDueSnapshot?.toFixed(2) ?? null,
        },
        hold: { reason: c.holdReason, until: c.holdUntil ? formatDateOnly(c.holdUntil) : null },
        executionAttempts: c.executionAttempts,
        totalRecovered: c.totalRecovered.toFixed(2),
        closedAt: c.closedAt?.toISOString() ?? null,
        closureReason: c.closureReason,
        history: c.actions.map((a) => ({
          id: a.id,
          type: a.type,
          actorName: a.actor ? a.actor.name : 'System',
          fromStatus: a.fromStatus,
          toStatus: a.toStatus,
          reason: a.reason,
          amount: a.amount?.toFixed(2) ?? null,
          attemptNumber: a.attemptNumber,
          isSingleOperator: a.isSingleOperator,
          details: a.details as Record<string, unknown> | null,
          createdAt: a.createdAt.toISOString(),
        })),
        guarantorUsage: [...guarantorUsage.values()].map((u) => ({ ...u, amount: u.amount.toFixed(2) })),
        preview,
        previewError,
        permissions: {
          canManage: can(AdminPermission.RECOVERY_MANAGE),
          canExecute: can(AdminPermission.RECOVERY_EXECUTE),
          canWaive: can(AdminPermission.PENALTY_WAIVE),
          isOwner: staff.role === UserRole.OWNER,
          issuedNotice: c.noticeIssuedById === staff.id,
        },
      },
    }
  } catch (error) {
    return fail(error, 'getRecoveryCaseQuery')
  }
}

export type RecoveryCaseDetail = Extract<Awaited<ReturnType<typeof getRecoveryCaseQuery>>, { success: true }>['data']

/** Recovery cases of one loan or of the participants of one e-ajo group (admin product pages). */
export async function getRecoveryCasesForProductQuery(params: { loanId?: string; eajoGroupId?: string }) {
  try {
    await requireAnyPermission([
      ...RECOVERY_VIEW_PERMISSIONS,
      AdminPermission.LOANS_READ,
      AdminPermission.LOANS_REVIEW,
      AdminPermission.EAJO_READ,
      AdminPermission.EAJO_MANAGE,
    ])
    const where = params.loanId
      ? { loanId: params.loanId }
      : params.eajoGroupId
        ? {
            eajoMemberId: {
              in: (
                await prisma.eAjoMember.findMany({ where: { groupId: params.eajoGroupId }, select: { id: true } })
              ).map((m) => m.id),
            },
          }
        : null
    if (!where) return { success: true as const, data: [] }
    const cases = await prisma.recoveryCase.findMany({
      where,
      orderBy: { dueDate: 'asc' },
      include: { borrower: { select: { name: true } } },
    })
    const described = await describeCases(cases)
    return {
      success: true as const,
      data: cases.map((c) => ({
        id: c.id,
        status: c.status,
        label: described.get(c.id)?.label ?? '',
        borrowerName: c.borrower.name,
        dueDate: formatDateOnly(c.dueDate),
        outstanding: described.get(c.id)?.outstanding ?? '0',
        noticeDeadline: c.noticeDeadline ? formatDateOnly(c.noticeDeadline) : null,
      })),
    }
  } catch (error) {
    return fail(error, 'getRecoveryCasesForProductQuery')
  }
}

export interface MemberRecoveryNotice {
  id: string
  role: 'BORROWER' | 'GUARANTOR'
  status: RecoveryCaseStatus
  label: string
  loanId: string | null
  dueDate: string
  amountDue: string
  outstanding: string
  noticeDeadline: string | null
  noticeIssuedAt: string | null
  totalRecovered: string
}

/**
 * Final notices about the member's own overdue obligations, and about obligations they guarantee
 * where the guarantor stage may apply (shown on the member loan and e-ajo pages).
 */
export async function getMyRecoveryNoticesQuery(userId: string) {
  try {
    await requireMemberOrStaffWithPermission(userId, [AdminPermission.MEMBERS_READ, ...RECOVERY_VIEW_PERMISSIONS])
    const cases = await prisma.recoveryCase.findMany({
      where: {
        noticeIssuedAt: { not: null },
        status: { in: [...RECOVERY_OPEN_STATUSES] },
        OR: [{ borrowerId: userId }, { guarantorId: userId }],
      },
      orderBy: { dueDate: 'asc' },
    })
    const result: MemberRecoveryNotice[] = []
    for (const c of cases) {
      const o = await loadRecoveryObligation(prisma, c.obligationType, c.obligationId)
      const role = c.borrowerId === userId ? 'BORROWER' : 'GUARANTOR'
      if (role === 'GUARANTOR') {
        // Guarantors only see notices that named them (the guarantor stage may apply).
        const notice = await prisma.recoveryAction.findFirst({
          where: { caseId: c.id, type: 'NOTICE_ISSUED' },
          orderBy: { createdAt: 'desc' },
          select: { details: true },
        })
        if (!(notice?.details as { guarantorNotified?: boolean } | null)?.guarantorNotified) continue
      }
      result.push({
        id: c.id,
        role,
        status: c.status,
        label:
          c.obligationType === RecoveryObligationType.LOAN_INSTALMENT
            ? `Loan instalment ${o?.sequenceNumber ?? ''}`
            : `E-ajo contribution ${o?.sequenceNumber ?? ''}`,
        loanId: c.loanId,
        dueDate: formatDateOnly(c.dueDate),
        amountDue: c.amountDueSnapshot?.toFixed(2) ?? '0.00',
        outstanding: o ? o.outstanding.toFixed(2) : "0.00",
        noticeDeadline: c.noticeDeadline ? formatDateOnly(c.noticeDeadline) : null,
        noticeIssuedAt: c.noticeIssuedAt?.toISOString() ?? null,
        totalRecovered: c.totalRecovered.toFixed(2),
      })
    }
    return { success: true as const, data: result }
  } catch (error) {
    return fail(error, 'getMyRecoveryNoticesQuery')
  }
}

export interface GuaranteeUsageRecord {
  id: string
  caseId: string
  role: 'GUARANTOR' | 'BORROWER'
  usedOn: string
  amount: string
  borrowerName: string
  guarantorName: string
  label: string
  reversed: boolean
}

/**
 * When a guarantor's savings paid a borrower's overdue debt (owner decision OQ-22). Kept for
 * reference and disputes only: the cooperative does not collect the amount for the guarantor.
 * The member sees the records where they are the guarantor or the borrower.
 */
export async function getGuaranteeUsageRecordsQuery(userId: string) {
  try {
    await requireMemberOrStaffWithPermission(userId, [AdminPermission.MEMBERS_READ, ...RECOVERY_VIEW_PERMISSIONS])
    const fundings = await prisma.recoveryFunding.findMany({
      where: {
        source: 'GUARANTOR_SAVINGS',
        OR: [{ payerId: userId }, { recoveryCase: { borrowerId: userId } }],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        payer: { select: { name: true } },
        action: { select: { id: true, createdAt: true, details: true } },
        recoveryCase: {
          select: { id: true, borrowerId: true, obligationType: true, obligationId: true, borrower: { select: { name: true } } },
        },
      },
    })
    const byAction = new Map<string, GuaranteeUsageRecord>()
    const labels = new Map<string, string>()
    for (const f of fundings) {
      const c = f.recoveryCase
      if (!labels.has(c.id)) {
        const o = await loadRecoveryObligation(prisma, c.obligationType, c.obligationId)
        labels.set(
          c.id,
          c.obligationType === RecoveryObligationType.LOAN_INSTALMENT
            ? `Loan instalment ${o?.sequenceNumber ?? ''}`
            : `E-ajo contribution ${o?.sequenceNumber ?? ''}`,
        )
      }
      const existing = byAction.get(f.action.id)
      const valueDate = (f.action.details as { valueDate?: string } | null)?.valueDate
      if (existing) {
        existing.amount = (Number(existing.amount) + Number(f.amount)).toFixed(2)
        existing.reversed = existing.reversed && Boolean(f.reversedAt)
        continue
      }
      byAction.set(f.action.id, {
        id: f.action.id,
        caseId: c.id,
        role: f.payerId === userId ? 'GUARANTOR' : 'BORROWER',
        usedOn: valueDate ?? formatDateOnly(f.action.createdAt),
        amount: f.amount.toFixed(2),
        borrowerName: c.borrower.name,
        guarantorName: f.payer.name,
        label: labels.get(c.id) ?? '',
        reversed: Boolean(f.reversedAt),
      })
    }
    return { success: true as const, data: [...byAction.values()] }
  } catch (error) {
    return fail(error, 'getGuaranteeUsageRecordsQuery')
  }
}
