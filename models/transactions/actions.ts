'use server'

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  DisbursementStatus,
  PaymentSource,
} from '@/generated/prisma/enums'
import type { DisbursementPurpose } from '@/generated/prisma/enums'
import { requireMemberOrStaffWithPermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { getWalletSummary } from '@/lib/services/wallet.service'

/**
 * Member money activity read from the payment/disbursement models (P5-04).
 *
 * The legacy `Transaction` table was removed in P5-04: receipts are `PaymentSubmission`s,
 * confirmed money in is a `Payment`, money out is a `Disbursement` and the wallet lives in the
 * journal (P2-03/P3-06).
 */

const ACTIVITY_PERMISSIONS = [
  AdminPermission.TRANSACTIONS_READ,
  AdminPermission.TRANSACTIONS_REVIEW,
  AdminPermission.MEMBERS_READ,
]

/** One row of the member dashboard's "Recent activity" list that is not a receipt upload. */
export type MemberMoneyActivity = {
  id: string
  reference: string
  /** IN = money credited to a product for the member; OUT = money paid out to the member. */
  direction: 'IN' | 'OUT'
  label: string
  amount: number
  status: string
  occurredAt: Date
}

/**
 * Returns the member's journal wallet balance (P2-03/P3-06).
 */
export const getUserLedgerBalances = async (userId: string) => {
  try {
    await requireMemberOrStaffWithPermission(userId, ACTIVITY_PERMISSIONS)

    const wallet = await getWalletSummary(userId)

    return {
      success: true,
      data: {
        /** Total journal wallet balance, including amounts held for withdrawals. */
        generalWalletBalance: wallet.totalBalance.toNumber(),
        /** Wallet money the member can use now (total minus holds). */
        availableWallet: wallet.availableBalance.toNumber(),
        heldBalance: wallet.heldBalance.toNumber(),
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getUserLedgerBalances',
      fallbackMessage: 'Failed to retrieve ledger balances',
      context: { userId },
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

const PAYMENT_SOURCE_LABEL: Record<PaymentSource, string> = {
  RECEIPT: 'Payment',
  WALLET: 'Paid from wallet',
  RECOVERY: 'Recovery payment',
  SUSPENSE_MATCH: 'Bank deposit matched',
}

const PAYOUT_LABEL: Record<DisbursementPurpose, string> = {
  LOAN_DISBURSEMENT: 'Loan paid out',
  SAVINGS_PAYOUT: 'Savings paid out',
  EAJO_PAYOUT: 'E-ajo payout',
  WALLET_WITHDRAWAL: 'Wallet withdrawal',
  MEMBER_SETTLEMENT: 'Settlement payout',
}

/**
 * Recent money movements that are not receipt uploads (receipts come from
 * `getMemberRecentSubmissions`): payments without a receipt (wallet, recovery) and payouts.
 * Bounded by `limit` (1–200, default 20) so near-live polling stays cheap.
 */
export const getMemberRecentMoneyActivity = async (
  userId: string,
  options?: { limit?: number },
) => {
  try {
    await requireMemberOrStaffWithPermission(userId, ACTIVITY_PERMISSIONS)

    const take =
      options?.limit && Number.isFinite(options.limit)
        ? Math.min(Math.max(Math.floor(options.limit), 1), 200)
        : 20

    const [payments, payouts] = await Promise.all([
      prisma.payment.findMany({
        where: { memberId: userId, submissionId: null },
        orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
        take,
        select: {
          id: true,
          paymentNumber: true,
          source: true,
          totalConfirmedAmount: true,
          status: true,
          confirmedAt: true,
        },
      }),
      prisma.disbursement.findMany({
        where: {
          recipientUserId: userId,
          status: { in: [DisbursementStatus.PAID, DisbursementStatus.FAILED] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        select: {
          id: true,
          disbursementNumber: true,
          purpose: true,
          amount: true,
          status: true,
          disbursedAt: true,
          createdAt: true,
        },
      }),
    ])

    const rows: MemberMoneyActivity[] = [
      ...payments.map((p) => ({
        id: p.id,
        reference: p.paymentNumber,
        direction: 'IN' as const,
        label: PAYMENT_SOURCE_LABEL[p.source],
        amount: Number(p.totalConfirmedAmount),
        status: p.status,
        occurredAt: p.confirmedAt,
      })),
      ...payouts.map((d) => ({
        id: d.id,
        reference: d.disbursementNumber,
        direction: 'OUT' as const,
        label: PAYOUT_LABEL[d.purpose],
        amount: Number(d.amount),
        status: d.status,
        occurredAt: d.disbursedAt ?? d.createdAt,
      })),
    ]
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, take)

    return { success: true, data: rows }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMemberRecentMoneyActivity',
      fallbackMessage: 'Failed to retrieve recent activity',
      context: { userId },
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
