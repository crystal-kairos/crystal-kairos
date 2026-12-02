'use server'

import { prisma } from '@/lib/prisma'
import { AdminPermission, WalletWithdrawalStatus } from '@/generated/prisma/enums'
import { requireMemberOrStaffWithPermission, requirePermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import {
  findOverdueObligations,
  getWithdrawalEligibility,
  listWalletWithdrawals,
} from '@/lib/services/withdrawal.service'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'

export interface WalletWithdrawalRow {
  id: string
  withdrawalNumber: string
  amount: number
  status: WalletWithdrawalStatus
  requestedAt: string
  bankName: string
  accountName: string
  accountNumberMasked: string
  /** Full number: only for staff, only while the withdrawal is APPROVED (to make the transfer). */
  accountNumber: string | null
  approvedAt: string | null
  approvedByName: string | null
  approvedById: string | null
  paidAt: string | null
  paidByName: string | null
  valueDate: string | null
  bankReference: string | null
  evidenceFileId: string | null
  rejectionReason: string | null
  rejectedAt: string | null
  failureReason: string | null
  failedAt: string | null
  cancelledAt: string | null
  disbursementNumber: string | null
}

type ListedWithdrawal = Awaited<ReturnType<typeof listWalletWithdrawals>>['rows'][number]

function toRow(w: ListedWithdrawal, showFullAccount: boolean): WalletWithdrawalRow {
  return {
    id: w.id,
    withdrawalNumber: w.withdrawalNumber,
    amount: w.amount.toNumber(),
    status: w.status,
    requestedAt: w.requestedAt.toISOString(),
    bankName: w.bankName,
    accountName: w.accountName,
    accountNumberMasked: maskAccountNumber(w.accountNumber),
    accountNumber: showFullAccount && w.status === WalletWithdrawalStatus.APPROVED ? w.accountNumber : null,
    approvedAt: w.approvedAt?.toISOString() ?? null,
    approvedByName: w.approvedBy?.name ?? null,
    approvedById: w.approvedById,
    paidAt: w.paidAt?.toISOString() ?? null,
    paidByName: w.paidBy?.name ?? null,
    valueDate: w.valueDate ? formatDateOnly(w.valueDate) : null,
    bankReference: w.bankReference,
    evidenceFileId: w.evidenceFileId,
    rejectionReason: w.rejectionReason,
    rejectedAt: w.rejectedAt?.toISOString() ?? null,
    failureReason: w.failureReason,
    failedAt: w.failedAt?.toISOString() ?? null,
    cancelledAt: w.cancelledAt?.toISOString() ?? null,
    disbursementNumber: w.disbursement?.disbursementNumber ?? null,
  }
}

/** Member wallet page: balances, whether a withdrawal can be requested, and history. */
export const getMemberWalletPage = async (userId: string, page = 1) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.WALLET_MANAGE,
      AdminPermission.WALLET_WITHDRAWALS_REVIEW,
    ])
    const [eligibility, history] = await Promise.all([
      getWithdrawalEligibility(userId),
      listWalletWithdrawals({ memberId: userId, page, pageSize: 20 }),
    ])
    const overdueTotal = eligibility.overdue.reduce((s, o) => s + o.outstanding.toNumber(), 0)
    return {
      success: true,
      data: {
        totalBalance: eligibility.wallet.totalBalance.toNumber(),
        heldBalance: eligibility.wallet.heldBalance.toNumber(),
        availableBalance: eligibility.wallet.availableBalance.toNumber(),
        minimum: eligibility.minimum.toNumber(),
        overdueCount: eligibility.overdue.length,
        overdueTotal,
        settlementOpen: eligibility.settlementOpen,
        accounts: eligibility.accounts.map((a) => ({
          id: a.id,
          bankName: a.bankName,
          accountName: a.accountName,
          accountNumberMasked: maskAccountNumber(a.accountNumber),
          isPrimary: a.isPrimary,
        })),
        history: {
          total: history.total,
          page: history.page,
          pageSize: history.pageSize,
          rows: history.rows.map((w) => toRow(w, false)),
        },
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMemberWalletPage',
      fallbackMessage: 'Failed to load the wallet.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const QUEUE_FILTERS: Record<string, WalletWithdrawalStatus[]> = {
  open: [WalletWithdrawalStatus.REQUESTED, WalletWithdrawalStatus.APPROVED],
  requested: [WalletWithdrawalStatus.REQUESTED],
  approved: [WalletWithdrawalStatus.APPROVED],
  paid: [WalletWithdrawalStatus.PAID],
  closed: [WalletWithdrawalStatus.REJECTED, WalletWithdrawalStatus.CANCELLED, WalletWithdrawalStatus.FAILED],
  all: [],
}

export type WalletWithdrawalQueueFilter = 'open' | 'requested' | 'approved' | 'paid' | 'closed' | 'all'

/** Admin queue (WALLET_WITHDRAWALS_REVIEW), oldest first, paginated. */
export const getWalletWithdrawalQueue = async (filter: WalletWithdrawalQueueFilter = 'open', page = 1) => {
  try {
    const actor = await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
    const statuses = QUEUE_FILTERS[filter] ?? QUEUE_FILTERS.open
    const [list, ageingAlertHours] = await Promise.all([
      listWalletWithdrawals({ statuses, page, pageSize: 25 }),
      getSocietySetting('walletWithdrawalAgeingAlertHours'),
    ])
    const today = lagosToday()
    // OQ-26: an alert only — open requests waiting longer than the setting are flagged, nothing else happens.
    const ageingCutoff = new Date(Date.now() - ageingAlertHours * 3_600_000)
    const ageingCount = await prisma.walletWithdrawal.count({
      where: { status: { in: QUEUE_FILTERS.open }, requestedAt: { lte: ageingCutoff } },
    })

    const memberChecks = new Map<string, { availableBalance: number; heldBalance: number; overdueCount: number }>()
    for (const w of list.rows) {
      if (w.status !== WalletWithdrawalStatus.REQUESTED || memberChecks.has(w.memberId)) continue
      const [wallet, overdue] = await Promise.all([
        getWalletSummary(w.memberId),
        findOverdueObligations(prisma, w.memberId, today),
      ])
      memberChecks.set(w.memberId, {
        availableBalance: wallet.availableBalance.toNumber(),
        heldBalance: wallet.heldBalance.toNumber(),
        overdueCount: overdue.length,
      })
    }

    return {
      success: true,
      data: {
        actorId: actor.id,
        filter,
        ageingAlertHours,
        ageingCount,
        total: list.total,
        page: list.page,
        pageSize: list.pageSize,
        rows: list.rows.map((w) => ({
          ...toRow(w, true),
          member: { id: w.member.id, name: w.member.name, username: w.member.username },
          memberCheck: memberChecks.get(w.memberId) ?? null,
          isAgeing: QUEUE_FILTERS.open.includes(w.status) && w.requestedAt <= ageingCutoff,
        })),
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getWalletWithdrawalQueue',
      fallbackMessage: 'Failed to load wallet withdrawals.',
    })
    return { success: false, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
