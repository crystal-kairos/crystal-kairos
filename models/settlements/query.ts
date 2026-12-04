'use server'

/**
 * Settlement case read models (P3-11). Only the OWNER and staff with SETTLEMENTS_MANAGE can see
 * cases, contact logs, payees and documents. Opening a case page shows the member's next of kin,
 * so the view is logged like any staff view of next-of-kin details. Money leaves as strings.
 */
import { prisma } from '@/lib/prisma'
import { AdminPermission, SettlementCaseStatus, SettlementPayeeStatus, UserRole } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { formatDateOnly } from '@/lib/domain/dates'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { logStaffSensitiveDataView } from '@/lib/services/audit.service'
import { getClosingBlockers, type SettlementBlocker, type SettlementSummary } from '@/lib/services/settlement.service'
import { OPEN_SETTLEMENT_STATUSES } from '@/lib/services/settlement-freeze'

function fail(error: unknown, actionName: string) {
  const err = toActionErrorResult(error, { actionName })
  return { success: false as const, error: err.error, code: err.code, correlationId: err.correlationId }
}

export type SettlementListFilter = 'OPEN' | 'CLOSED' | 'CANCELLED' | 'ALL'

export async function listSettlementCasesQuery(params: { filter?: SettlementListFilter } = {}) {
  try {
    await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const filter = params.filter ?? 'OPEN'
    const where =
      filter === 'OPEN'
        ? { status: { in: [...OPEN_SETTLEMENT_STATUSES] } }
        : filter === 'ALL'
          ? {}
          : { status: filter as SettlementCaseStatus }
    const rows = await prisma.memberSettlementCase.findMany({
      where,
      orderBy: { openedAt: 'desc' },
      take: 200,
      include: {
        member: { select: { id: true, name: true, membership: { select: { membershipNumber: true } } } },
        openedBy: { select: { name: true } },
      },
    })
    const grouped = await prisma.memberSettlementCase.groupBy({ by: ['status'], _count: { _all: true } })
    const counts: Partial<Record<SettlementCaseStatus, number>> = {}
    for (const g of grouped) counts[g.status] = g._count._all
    return {
      success: true as const,
      data: {
        counts,
        rows: rows.map((c) => ({
          id: c.id,
          caseNumber: c.caseNumber,
          type: c.type,
          status: c.status,
          eventDate: formatDateOnly(c.eventDate),
          openedAt: c.openedAt.toISOString(),
          openedByName: c.openedBy.name,
          member: { id: c.member.id, name: c.member.name, membershipNumber: c.member.membership?.membershipNumber ?? null },
          netAmount: c.netAmount?.toFixed(2) ?? null,
        })),
      },
    }
  } catch (error) {
    return fail(error, 'listSettlementCasesQuery')
  }
}

export async function getSettlementCaseQuery(caseId: string) {
  try {
    const actor = await requirePermission(AdminPermission.SETTLEMENTS_MANAGE)
    const c = await prisma.memberSettlementCase.findUnique({
      where: { id: caseId },
      include: {
        member: {
          select: {
            id: true,
            name: true,
            isActive: true,
            deactivationReason: true,
            membership: { select: { membershipNumber: true } },
            nextOfKin: true,
          },
        },
        openedBy: { select: { name: true } },
        computedBy: { select: { name: true } },
        approvedBy: { select: { name: true } },
        closedBy: { select: { name: true } },
        cancelledBy: { select: { name: true } },
        contactLogs: { orderBy: [{ contactedOn: 'desc' }, { createdAt: 'desc' }], include: { staffUser: { select: { name: true } } } },
        payees: { orderBy: { createdAt: 'asc' }, include: { disbursement: true, createdBy: { select: { name: true } } } },
        documents: { orderBy: { createdAt: 'desc' }, include: { file: true, uploadedBy: { select: { name: true } } } },
      },
    })
    if (!c) return { success: false as const, error: 'Settlement case not found.', code: 'NOT_FOUND', correlationId: undefined }

    const nok = c.member.nextOfKin
    if (nok) {
      await logStaffSensitiveDataView({ staffId: actor.id, staffRole: actor.role, memberId: c.memberId, dataType: 'NEXT_OF_KIN' }).catch(() => {})
    }

    const closingBlockers: SettlementBlocker[] =
      c.status === SettlementCaseStatus.APPROVED || c.status === SettlementCaseStatus.PAYING
        ? await getClosingBlockers(prisma, c)
        : []
    const activePayees = c.payees.filter((p) => p.status !== SettlementPayeeStatus.REMOVED)
    const percentageTotal = activePayees.reduce((s, p) => s + Number(p.percentage), 0)

    return {
      success: true as const,
      data: {
        viewer: { id: actor.id, isOwner: actor.role === UserRole.OWNER },
        id: c.id,
        caseNumber: c.caseNumber,
        type: c.type,
        status: c.status,
        eventDate: formatDateOnly(c.eventDate),
        reason: c.reason,
        notes: c.notes,
        openedAt: c.openedAt.toISOString(),
        openedByName: c.openedBy.name,
        awaitingClaimAt: c.awaitingClaimAt?.toISOString() ?? null,
        computedAt: c.computedAt?.toISOString() ?? null,
        computedByName: c.computedBy?.name ?? null,
        approvedAt: c.approvedAt?.toISOString() ?? null,
        approvedByName: c.approvedBy?.name ?? null,
        approvedById: c.approvedById,
        closedAt: c.closedAt?.toISOString() ?? null,
        closedByName: c.closedBy?.name ?? null,
        closeNote: c.closeNote,
        cancelledAt: c.cancelledAt?.toISOString() ?? null,
        cancelledByName: c.cancelledBy?.name ?? null,
        cancelReason: c.cancelReason,
        netAmount: c.netAmount?.toFixed(2) ?? null,
        summary: (c.summary as unknown as SettlementSummary | null) ?? null,
        member: {
          id: c.member.id,
          name: c.member.name,
          membershipNumber: c.member.membership?.membershipNumber ?? null,
          isActive: c.member.isActive,
          deactivationReason: c.member.deactivationReason,
        },
        nextOfKin: nok
          ? {
              id: nok.id,
              name: nok.name,
              phoneNumber: nok.phoneNumber,
              relationship: nok.relationship,
              address: nok.address,
              occupation: nok.occupation,
              bankName: nok.bankName,
              accountName: nok.accountName,
              accountNumberMasked: maskAccountNumber(nok.accountNumber),
            }
          : null,
        contactLogs: c.contactLogs.map((l) => ({
          id: l.id,
          contactedOn: formatDateOnly(l.contactedOn),
          method: l.method,
          contactPerson: l.contactPerson,
          relationship: l.relationship,
          linkedToNextOfKin: Boolean(l.nextOfKinId),
          summary: l.summary,
          staffName: l.staffUser.name,
          createdAt: l.createdAt.toISOString(),
        })),
        payees: c.payees.map((p) => ({
          id: p.id,
          name: p.name,
          relationship: p.relationship,
          bankName: p.bankName,
          accountName: p.accountName,
          accountNumberMasked: maskAccountNumber(p.accountNumber),
          isVerified: p.isVerified,
          percentage: p.percentage.toFixed(2),
          amount: p.amount?.toFixed(2) ?? null,
          status: p.status,
          removeReason: p.removeReason,
          disbursementNumber: p.disbursement?.disbursementNumber ?? null,
          paidAt: p.disbursement?.disbursedAt?.toISOString() ?? null,
          valueDate: p.disbursement?.status === 'PAID' ? formatDateOnly(p.disbursement.valueDate) : null,
          bankReference: p.disbursement?.bankReference ?? null,
          createdByName: p.createdBy.name,
        })),
        percentageTotal: percentageTotal.toFixed(2),
        documents: c.documents.map((d) => ({
          id: d.id,
          kind: d.kind,
          description: d.description,
          fileId: d.fileId,
          fileName: d.file.originalFilename,
          uploadedByName: d.uploadedBy.name,
          createdAt: d.createdAt.toISOString(),
        })),
        closingBlockers,
      },
    }
  } catch (error) {
    return fail(error, 'getSettlementCaseQuery')
  }
}

export type SettlementCaseView = Extract<Awaited<ReturnType<typeof getSettlementCaseQuery>>, { success: true }>['data']
export type SettlementListRow = Extract<Awaited<ReturnType<typeof listSettlementCasesQuery>>, { success: true }>['data']['rows'][number]
