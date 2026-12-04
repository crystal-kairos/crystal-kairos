/**
 * P3-07 — money-out overview. Each kind of outgoing payment is a separate operation with its own
 * amount, recipient account and permission: loan disbursements, savings payouts, e-ajo payouts,
 * wallet withdrawals (P3-08) and member settlements (P3-11). This lists what is waiting — loans
 * accepted but not yet paid, and disbursements requested or approved — with the account to pay
 * into. The actions themselves stay on each product's page, where dual control (A-19) applies.
 */
import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  DisbursementPurpose,
  DisbursementStatus,
  LoanStatus,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { formatDateOnly } from '@/lib/domain/dates'

type Actor = Pick<StaffActor, 'id' | 'role' | 'permissions'>

/** The permission that pays out each kind; holders see the full account number. */
export const PAYOUT_PERMISSION_BY_PURPOSE: Record<DisbursementPurpose, AdminPermission> = {
  LOAN_DISBURSEMENT: AdminPermission.LOANS_DISBURSE,
  SAVINGS_PAYOUT: AdminPermission.SAVINGS_PAYOUTS_MANAGE,
  EAJO_PAYOUT: AdminPermission.EAJO_PAYOUTS_MANAGE,
  WALLET_WITHDRAWAL: AdminPermission.WALLET_WITHDRAWALS_REVIEW,
  MEMBER_SETTLEMENT: AdminPermission.SETTLEMENTS_MANAGE,
}

export const PAYOUT_KIND_LABEL: Record<DisbursementPurpose, string> = {
  LOAN_DISBURSEMENT: 'Loan disbursement',
  SAVINGS_PAYOUT: 'Savings payout',
  EAJO_PAYOUT: 'E-ajo payout',
  WALLET_WITHDRAWAL: 'Wallet withdrawal',
  MEMBER_SETTLEMENT: 'Member settlement',
}

export interface MoneyOutItem {
  key: string
  kind: DisbursementPurpose
  kindLabel: string
  stage: 'READY_TO_PAY' | 'REQUESTED' | 'APPROVED'
  reference: string | null
  member: { id: string; name: string; membershipNumber: string | null }
  amount: number
  account: { bankName: string; accountName: string; accountNumber: string; masked: boolean } | null
  requestedAt: string
  requestedByName: string | null
  approvedByName: string | null
  /** Where the action is taken (product page). */
  actionHref: string | null
  /** True when this viewer may act on it (has the payout permission for its kind). */
  canAct: boolean
}

function canSee(actor: Actor, purpose: DisbursementPurpose) {
  return hasPermissionInSet(actor.role, actor.permissions, [AdminPermission.TRANSACTIONS_READ, PAYOUT_PERMISSION_BY_PURPOSE[purpose]], 'ANY')
}
function canAct(actor: Actor, purpose: DisbursementPurpose) {
  return hasPermissionInSet(actor.role, actor.permissions, PAYOUT_PERMISSION_BY_PURPOSE[purpose])
}

function account(
  acc: { bankName: string; accountName: string; accountNumber: string } | null | undefined,
  full: boolean,
): MoneyOutItem['account'] {
  if (!acc) return null
  return {
    bankName: acc.bankName,
    accountName: acc.accountName,
    accountNumber: full ? acc.accountNumber : maskAccountNumber(acc.accountNumber),
    masked: !full,
  }
}

export async function listMoneyOutQueue(actor: Actor, db: typeof prisma = prisma) {
  const visible = (Object.keys(PAYOUT_PERMISSION_BY_PURPOSE) as DisbursementPurpose[]).filter((p) => canSee(actor, p))
  const items: MoneyOutItem[] = []

  // Loans accepted by the member (and guarantor) and waiting for the transfer.
  if (visible.includes(DisbursementPurpose.LOAN_DISBURSEMENT)) {
    const full = canAct(actor, DisbursementPurpose.LOAN_DISBURSEMENT)
    const loans = await db.loan.findMany({
      where: { status: LoanStatus.ACCEPTED },
      orderBy: { updatedAt: 'asc' },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            membership: { select: { membershipNumber: true } },
            bankAccounts: {
              orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
              take: 1,
              select: { bankName: true, accountName: true, accountNumber: true },
            },
          },
        },
      },
    })
    const approverIds = [...new Set(loans.map((l) => l.approvedBy).filter((x): x is string => Boolean(x)))]
    const approvers = new Map(
      (await db.user.findMany({ where: { id: { in: approverIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    )
    for (const l of loans) {
      items.push({
        key: `loan:${l.id}`,
        kind: DisbursementPurpose.LOAN_DISBURSEMENT,
        kindLabel: PAYOUT_KIND_LABEL.LOAN_DISBURSEMENT,
        stage: 'READY_TO_PAY',
        reference: null,
        member: { id: l.user.id, name: l.user.name, membershipNumber: l.user.membership?.membershipNumber ?? null },
        amount: Number(l.approvedAmount ?? l.requestedAmount),
        account: account(l.user.bankAccounts[0], full),
        requestedAt: l.updatedAt.toISOString(),
        requestedByName: null,
        approvedByName: l.approvedBy ? approvers.get(l.approvedBy) ?? null : null,
        actionHref: `/admin/loans/${l.id}`,
        canAct: full,
      })
    }
  }

  // P3-08: wallet withdrawals asked for by the member and not yet approved (no disbursement yet).
  if (visible.includes(DisbursementPurpose.WALLET_WITHDRAWAL)) {
    const full = canAct(actor, DisbursementPurpose.WALLET_WITHDRAWAL)
    const requested = await db.walletWithdrawal.findMany({
      where: { status: WalletWithdrawalStatus.REQUESTED },
      orderBy: { requestedAt: 'asc' },
      include: { member: { select: { id: true, name: true, membership: { select: { membershipNumber: true } } } } },
    })
    for (const w of requested) {
      items.push({
        key: `wallet-withdrawal:${w.id}`,
        kind: DisbursementPurpose.WALLET_WITHDRAWAL,
        kindLabel: PAYOUT_KIND_LABEL.WALLET_WITHDRAWAL,
        stage: 'REQUESTED',
        reference: w.withdrawalNumber,
        member: { id: w.member.id, name: w.member.name, membershipNumber: w.member.membership?.membershipNumber ?? null },
        amount: Number(w.amount),
        account: account(w, full), // the snapshot taken at request time
        requestedAt: w.requestedAt.toISOString(),
        requestedByName: w.member.name,
        approvedByName: null,
        actionHref: '/admin/wallet-withdrawals?filter=requested',
        canAct: full,
      })
    }
  }

  // Disbursements requested or approved but not yet paid.
  const disbursements = await db.disbursement.findMany({
    where: {
      status: { in: [DisbursementStatus.REQUESTED, DisbursementStatus.APPROVED] },
      purpose: { in: visible },
    },
    orderBy: { createdAt: 'asc' },
    include: {
      recipient: { select: { id: true, name: true, membership: { select: { membershipNumber: true } } } },
      bankAccount: { select: { bankName: true, accountName: true, accountNumber: true } },
      requestedBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
      savingsWithdrawal: { select: { id: true } },
      loan: { select: { id: true } },
      eajoPayout: { select: { eajoMember: { select: { groupId: true } } } },
      walletWithdrawal: { select: { bankName: true, accountName: true, accountNumber: true } },
      settlementPayee: { select: { settlementCaseId: true, bankName: true, accountName: true, accountNumber: true } },
    },
  })
  for (const d of disbursements) {
    const full = canAct(actor, d.purpose)
    const actionHref =
      d.purpose === DisbursementPurpose.SAVINGS_PAYOUT && d.savingsWithdrawal
        ? `/admin/savings/accounts/${d.savingsWithdrawal.id}`
        : d.purpose === DisbursementPurpose.LOAN_DISBURSEMENT && d.loan
          ? `/admin/loans/${d.loan.id}`
          : d.purpose === DisbursementPurpose.EAJO_PAYOUT && d.eajoPayout
            ? `/admin/eajo/${d.eajoPayout.eajoMember.groupId}`
            : d.purpose === DisbursementPurpose.WALLET_WITHDRAWAL
              ? '/admin/wallet-withdrawals?filter=approved'
              : d.purpose === DisbursementPurpose.MEMBER_SETTLEMENT && d.settlementPayee
                ? `/admin/settlements/${d.settlementPayee.settlementCaseId}`
                : null
    items.push({
      key: `disbursement:${d.id}`,
      kind: d.purpose,
      kindLabel: PAYOUT_KIND_LABEL[d.purpose],
      stage: d.status === DisbursementStatus.APPROVED ? 'APPROVED' : 'REQUESTED',
      reference: d.disbursementNumber,
      member: { id: d.recipient.id, name: d.recipient.name, membershipNumber: d.recipient.membership?.membershipNumber ?? null },
      amount: Number(d.amount),
      // P3-08: a wallet withdrawal is paid to the account snapshotted at request time
      // P3-11: a settlement payout goes to the payee's verified account snapshot
      account: account(d.walletWithdrawal ?? d.settlementPayee ?? d.bankAccount, full),
      requestedAt: d.createdAt.toISOString(),
      requestedByName: d.requestedBy?.name ?? null,
      approvedByName: d.approvedBy?.name ?? null,
      actionHref,
      canAct: full,
    })
  }

  items.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
  const totals = items.reduce<Partial<Record<DisbursementPurpose, { count: number; amount: number }>>>((acc, i) => {
    const t = acc[i.kind] ?? { count: 0, amount: 0 }
    acc[i.kind] = { count: t.count + 1, amount: t.amount + i.amount }
    return acc
  }, {})
  return { items, totals, visibleKinds: visible, asOf: formatDateOnly(new Date()) }
}
