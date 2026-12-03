'use server'

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  EAjoMemberStatus,
  LedgerAccountType,
  LoanStatus,
  SavingsStatus,
  UnidentifiedDepositStatus,
  UserRole,
} from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'
import { requirePermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { roundMoney } from '@/lib/domain/money'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import {
  getAgeingUnmatchedDeposits,
  getBankReconciliationView,
  getLedgerCashBalance,
  suggestMatchesForDeposit,
  type MatchSuggestion,
} from '@/lib/services/reconciliation.service'

/* Read side of the reconciliation pages (PR P3-10). RECONCILIATION_MANAGE only. */

export type DepositFilter = 'UNMATCHED' | 'ASSIGNED' | 'MATCHED' | 'REFUNDED' | 'ALL'

export interface UnidentifiedDepositRow {
  id: string
  depositNumber: string
  amount: string
  valueDate: string
  ageDays: number
  bankReference: string
  narration: string | null
  senderName: string | null
  evidenceFileId: string
  status: UnidentifiedDepositStatus
  recordedBy: string
  recordedAt: string
  recordReason: string
  resolvedBy: string | null
  resolvedAt: string | null
  resolutionReason: string | null
  memberName: string | null
  membershipNumber: string | null
  paymentNumber: string | null
  submissionNumber: string | null
  refund: {
    recipientName: string | null
    bankName: string | null
    accountNumberMasked: string | null
    bankReference: string | null
    valueDate: string | null
    evidenceFileId: string | null
  } | null
}

const PAGE_SIZE = 25

/** The unidentified deposits list with the suspense total and the ageing alert. */
export const getUnidentifiedDepositsPage = async (filter: DepositFilter = 'UNMATCHED', page = 1) => {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const where: Prisma.UnidentifiedDepositWhereInput = filter === 'ALL' ? {} : { status: filter }
    const today = lagosToday()
    const [total, rows, suspense, ageing] = await Promise.all([
      prisma.unidentifiedDeposit.count({ where }),
      prisma.unidentifiedDeposit.findMany({
        where,
        orderBy: [{ valueDate: filter === 'UNMATCHED' ? 'asc' : 'desc' }, { depositNumber: 'desc' }],
        skip: (Math.max(1, page) - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: {
          recordedBy: { select: { name: true } },
          resolvedBy: { select: { name: true } },
          member: { select: { name: true, membership: { select: { membershipNumber: true } } } },
          payment: { select: { paymentNumber: true } },
          matchedSubmission: { select: { submissionNumber: true } },
        },
      }),
      prisma.journalLine.aggregate({
        where: { accountType: LedgerAccountType.SUSPENSE_UNIDENTIFIED },
        _sum: { debit: true, credit: true },
      }),
      getAgeingUnmatchedDeposits(prisma, today),
    ])
    const todayMs = Date.parse(`${today}T00:00:00Z`)
    const data: UnidentifiedDepositRow[] = rows.map((d) => ({
      id: d.id,
      depositNumber: d.depositNumber,
      amount: d.amount.toFixed(2),
      valueDate: formatDateOnly(d.valueDate),
      ageDays: Math.max(0, Math.round((todayMs - Date.parse(`${formatDateOnly(d.valueDate)}T00:00:00Z`)) / 86_400_000)),
      bankReference: d.bankReference,
      narration: d.narration,
      senderName: d.senderName,
      evidenceFileId: d.evidenceFileId,
      status: d.status,
      recordedBy: d.recordedBy.name,
      recordedAt: d.recordedAt.toISOString(),
      recordReason: d.recordReason,
      resolvedBy: d.resolvedBy?.name ?? null,
      resolvedAt: d.resolvedAt?.toISOString() ?? null,
      resolutionReason: d.resolutionReason,
      memberName: d.member?.name ?? null,
      membershipNumber: d.member?.membership?.membershipNumber ?? null,
      paymentNumber: d.payment?.paymentNumber ?? null,
      submissionNumber: d.matchedSubmission?.submissionNumber ?? null,
      refund:
        d.status === UnidentifiedDepositStatus.REFUNDED
          ? {
              recipientName: d.refundRecipientName,
              bankName: d.refundBankName,
              accountNumberMasked: d.refundAccountNumber ? maskAccountNumber(d.refundAccountNumber) : null,
              bankReference: d.refundBankReference,
              valueDate: d.refundValueDate ? formatDateOnly(d.refundValueDate) : null,
              evidenceFileId: d.refundEvidenceFileId,
            }
          : null,
    }))
    // Suspense is a liability: credits − debits is the money waiting to be identified.
    const suspenseBalance = roundMoney(
      Number(suspense._sum.credit ?? 0) - Number(suspense._sum.debit ?? 0),
    ).toFixed(2)
    return {
      success: true,
      data: { actorId: actor.id, filter, page: Math.max(1, page), pageSize: PAGE_SIZE, total, rows: data, suspenseBalance, ageing, today },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getUnidentifiedDepositsPage',
      fallbackMessage: 'Failed to load unidentified deposits.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Pending receipts that look like this deposit (same reference, amount or a close date). */
export const getDepositMatchSuggestions = async (depositId: string) => {
  try {
    await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data: MatchSuggestion[] = await suggestMatchesForDeposit(prisma, depositId)
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getDepositMatchSuggestions',
      fallbackMessage: 'Failed to load matching receipts.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export interface AssignableMember {
  id: string
  name: string
  membershipNumber: string | null
  targets: { type: 'LOAN' | 'EAJO' | 'SAVINGS'; id: string; label: string }[]
}

/** Active members matching a name, email or membership number, with their open obligations. */
export const searchMembersForAssignment = async (query: string) => {
  try {
    await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const q = query.trim()
    if (q.length < 2) return { success: true, data: [] as AssignableMember[] }
    const members = await prisma.user.findMany({
      where: {
        role: UserRole.USER,
        isActive: true,
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { membership: { membershipNumber: { contains: q, mode: 'insensitive' } } },
        ],
      },
      take: 10,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        membership: { select: { membershipNumber: true } },
        loans: {
          where: { status: { in: [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE] } },
          select: { id: true, approvedAmount: true, status: true },
        },
        eAjoMembers: {
          where: { status: EAjoMemberStatus.ACTIVE },
          select: { id: true, group: { select: { title: true } } },
        },
        savings: {
          where: { status: { in: [SavingsStatus.PENDING, SavingsStatus.ACTIVE] } },
          select: { id: true, savingsType: true, status: true, product: { select: { title: true } } },
        },
      },
    })
    const data: AssignableMember[] = members.map((m) => ({
      id: m.id,
      name: m.name,
      membershipNumber: m.membership?.membershipNumber ?? null,
      targets: [
        ...m.loans.map((l) => ({
          type: 'LOAN' as const,
          id: l.id,
          label: `Loan ₦${l.approvedAmount ? roundMoney(l.approvedAmount).toFixed(2) : '—'} (${l.status.toLowerCase()})`,
        })),
        ...m.eAjoMembers.map((e) => ({ type: 'EAJO' as const, id: e.id, label: `E-ajo: ${e.group.title}` })),
        ...m.savings.map((s) => ({
          type: 'SAVINGS' as const,
          id: s.id,
          label: `Savings: ${s.product?.title ?? s.savingsType.toLowerCase()}${s.status === SavingsStatus.PENDING ? ' (first deposit)' : ''}`,
        })),
      ],
    }))
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'searchMembersForAssignment',
      fallbackMessage: 'Failed to search members.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Reconciliation list with the current ledger cash and suspense position. */
export const getReconciliationsOverview = async () => {
  try {
    await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const today = lagosToday()
    const [recs, cash, ageing, unmatched] = await Promise.all([
      prisma.bankReconciliation.findMany({
        orderBy: { asOfDate: 'desc' },
        take: 50,
        include: { createdBy: { select: { name: true } }, closedBy: { select: { name: true } }, _count: { select: { items: true } } },
      }),
      getLedgerCashBalance(prisma, today),
      getAgeingUnmatchedDeposits(prisma, today),
      prisma.unidentifiedDeposit.aggregate({
        where: { status: UnidentifiedDepositStatus.UNMATCHED },
        _count: { _all: true },
        _sum: { amount: true },
      }),
    ])
    const last = recs[0]
    return {
      success: true,
      data: {
        today,
        ledgerCashToday: cash.toFixed(2),
        unmatchedDeposits: {
          count: unmatched._count._all,
          amount: roundMoney(unmatched._sum.amount ?? 0).toFixed(2),
        },
        ageing,
        suggestedPeriodStart: last ? formatDateOnly(new Date(last.asOfDate.getTime() + 86_400_000)) : null,
        reconciliations: recs.map((r) => ({
          id: r.id,
          periodStart: formatDateOnly(r.periodStart),
          asOfDate: formatDateOnly(r.asOfDate),
          status: r.status,
          statementBalance: r.statementBalance.toFixed(2),
          ledgerBalance: r.ledgerBalance.toFixed(2),
          difference: r.difference.toFixed(2),
          tickedCount: r._count.items,
          createdBy: r.createdBy.name,
          closedBy: r.closedBy?.name ?? null,
          closedAt: r.closedAt?.toISOString() ?? null,
        })),
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getReconciliationsOverview',
      fallbackMessage: 'Failed to load reconciliations.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** One reconciliation with its cash entries, ticks, deposits and difference. */
export const getReconciliationDetail = async (reconciliationId: string) => {
  try {
    await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const data = await getBankReconciliationView(prisma, reconciliationId)
    return { success: true, data }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getReconciliationDetail',
      fallbackMessage: 'Failed to load the reconciliation.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Dashboard tile: unmatched deposits older than the alert setting (empty for staff without access). */
export const getUnmatchedDepositAlert = async () => {
  try {
    await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    return { success: true, data: await getAgeingUnmatchedDeposits(prisma) }
  } catch {
    return { success: false, data: null }
  }
}
