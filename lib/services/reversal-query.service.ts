/**
 * P3-09 read models for the reversals screen (/admin/reversals). Plain serialisable data.
 */
import { Prisma } from '@/generated/prisma/client'
import {
  AllocationTargetType,
  DisbursementPurpose,
  DisbursementStatus,
  PaymentStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { toLagosDateString } from '@/lib/domain/dates'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { findFirstDepositConflicts } from '@/lib/services/savings.service'
import { listOpenReversalWork, reversalNeedsOwner } from '@/lib/services/reversal.service'
import { normalisePage } from '@/lib/domain/pagination'

const PAGE_SIZE = 20

const TARGET_LABELS: Record<AllocationTargetType, string> = {
  SAVINGS: 'Savings',
  LOAN: 'Loan',
  EAJO: 'E-ajo',
  WALLET: 'Wallet credit',
  FEE: 'Fee',
}

function memberFilter(q?: string): Prisma.UserWhereInput | undefined {
  if (!q) return undefined
  return {
    OR: [
      { name: { contains: q, mode: 'insensitive' } },
      { username: { contains: q, mode: 'insensitive' } },
    ],
  }
}

export async function searchReversals(params: { q?: string; page?: number }) {
  const q = params.q?.trim() || undefined
  const page = normalisePage({ page: params.page }).page
  const threshold = await getSocietySetting('reversalOwnerThreshold')
  const now = new Date()

  const paymentWhere: Prisma.PaymentWhereInput = q
    ? { OR: [{ paymentNumber: { contains: q, mode: 'insensitive' } }, { member: memberFilter(q) }] }
    : {}
  const [payments, totalPayments, disbursements, work] = await Promise.all([
    prisma.payment.findMany({
      where: paymentWhere,
      orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        member: { select: { id: true, name: true, username: true } },
        allocations: { select: { targetType: true } },
        submission: { select: { submissionNumber: true } },
      },
    }),
    prisma.payment.count({ where: paymentWhere }),
    prisma.disbursement.findMany({
      where: {
        status: DisbursementStatus.PAID,
        purpose: { in: [DisbursementPurpose.WALLET_WITHDRAWAL, DisbursementPurpose.EAJO_PAYOUT, DisbursementPurpose.LOAN_DISBURSEMENT] },
        ...(q
          ? { OR: [{ disbursementNumber: { contains: q, mode: 'insensitive' } }, { recipient: memberFilter(q) }] }
          : {}),
      },
      orderBy: [{ disbursedAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE,
      include: { recipient: { select: { id: true, name: true, username: true } } },
    }),
    listOpenReversalWork(),
  ])

  return {
    page,
    totalPages: Math.max(1, Math.ceil(totalPayments / PAGE_SIZE)),
    threshold,
    payments: payments.map((p) => ({
      id: p.id,
      paymentNumber: p.paymentNumber,
      submissionNumber: p.submission?.submissionNumber ?? null,
      source: p.source,
      status: p.status,
      amount: p.totalConfirmedAmount.toNumber(),
      valueDate: toLagosDateString(p.valueDate),
      confirmedAt: p.confirmedAt.toISOString(),
      member: p.member,
      products: [...new Set(p.allocations.map((a) => TARGET_LABELS[a.targetType]))],
      needsOwner:
        p.status === PaymentStatus.CONFIRMED &&
        reversalNeedsOwner({ amount: p.totalConfirmedAmount, confirmedAt: p.confirmedAt, threshold, now }).needsOwner,
    })),
    disbursements: disbursements.map((d) => ({
      id: d.id,
      disbursementNumber: d.disbursementNumber,
      purpose: d.purpose,
      amount: d.amount.toNumber(),
      valueDate: toLagosDateString(d.valueDate),
      disbursedAt: d.disbursedAt?.toISOString() ?? null,
      recipient: d.recipient,
      needsOwner: reversalNeedsOwner({ amount: d.amount, confirmedAt: d.disbursedAt ?? d.createdAt, threshold, now }).needsOwner,
    })),
    alerts: work.alerts.map((a) => ({
      id: a.id,
      kind: a.kind,
      member: a.member,
      sourceType: a.sourceType,
      requiredAmount: a.requiredAmount.toNumber(),
      availableAmount: a.availableAmount.toNumber(),
      shortfall: a.shortfall.toNumber(),
      createdAt: a.createdAt.toISOString(),
    })),
    tasks: work.tasks.map((t) => ({
      id: t.id,
      kind: t.kind,
      member: t.member,
      paymentNumber: t.payment.paymentNumber,
      amount: t.payment.totalConfirmedAmount.toNumber(),
      reason: t.reason,
      requestedBy: t.requestedBy.name,
      createdAt: t.createdAt.toISOString(),
    })),
  }
}

/** What reversing this payment would touch (shown in the dialog before staff confirm). */
export async function getPaymentForReversal(paymentId: string) {
  const p = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      member: { select: { id: true, name: true, username: true } },
      allocations: { orderBy: { createdAt: 'asc' } },
      reversedBy: { select: { name: true } },
    },
  })
  if (!p) throw new AppError('NOT_FOUND', 'Payment not found.', { statusCode: 404 })
  const threshold = await getSocietySetting('reversalOwnerThreshold')
  const authority = reversalNeedsOwner({ amount: p.totalConfirmedAmount, confirmedAt: p.confirmedAt, threshold })
  const firstDepositConflicts = await prisma.$transaction((tx) => findFirstDepositConflicts(tx, p.id))
  const walletCredit = p.allocations
    .filter((a) => a.targetType === AllocationTargetType.WALLET && a.status === 'ACTIVE')
    .reduce((s, a) => s + a.amount.toNumber(), 0)
  return {
    id: p.id,
    paymentNumber: p.paymentNumber,
    source: p.source,
    status: p.status,
    amount: p.totalConfirmedAmount.toNumber(),
    valueDate: toLagosDateString(p.valueDate),
    confirmedAt: p.confirmedAt.toISOString(),
    reversedAt: p.reversedAt?.toISOString() ?? null,
    reversedBy: p.reversedBy?.name ?? null,
    reversalReason: p.reversalReason,
    member: p.member,
    walletCredit,
    needsOwner: authority.needsOwner,
    tooOld: authority.tooOld,
    aboveThreshold: authority.aboveThreshold,
    threshold,
    firstDepositBlocked: firstDepositConflicts.length > 0,
    allocations: p.allocations.map((a) => ({
      id: a.id,
      product: TARGET_LABELS[a.targetType],
      component: a.componentType,
      amount: a.amount.toNumber(),
      status: a.status,
    })),
  }
}

export type ReversalSearchResult = Awaited<ReturnType<typeof searchReversals>>
export type PaymentForReversal = Awaited<ReturnType<typeof getPaymentForReversal>>
