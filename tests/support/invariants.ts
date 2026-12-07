/**
 * P5-01 assertion helpers around `lib/invariants/financial-invariants.ts`.
 */
import { expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import { checkFinancialInvariants, type InvariantScope } from '@/lib/invariants/financial-invariants'

/** Fails with every violation listed (code + message) so a broken rule is easy to read. */
export async function expectInvariantsHold(scope: InvariantScope) {
  const result = await checkFinancialInvariants(scope)
  expect(result.violations.map((v) => `${v.code}: ${v.message}`)).toEqual([])
}

/**
 * A fingerprint of everything money-related that belongs to `memberIds`: row counts and sums of
 * the ledger, payments, allocations, schedules, accruals, lots, reservations and recovery rows.
 * Replaying an idempotent operation must leave it unchanged.
 */
export async function financialFingerprint(memberIds: string[]) {
  const m = { in: memberIds }
  const [lines, payments, allocations, instalments, loanPenalties, eajoPeriods, eajoPenalties, lots, accruals, reservations, recovery, withdrawals, submissions, savings] =
    await Promise.all([
      prisma.journalLine.aggregate({ where: { memberId: m }, _count: { _all: true }, _sum: { debit: true, credit: true } }),
      prisma.payment.groupBy({ by: ['status'], where: { memberId: m }, _count: { _all: true }, _sum: { totalConfirmedAmount: true }, orderBy: { status: 'asc' } }),
      prisma.paymentAllocation.groupBy({ by: ['status'], where: { payment: { memberId: m } }, _count: { _all: true }, _sum: { amount: true }, orderBy: { status: 'asc' } }),
      prisma.loanInstalment.aggregate({
        where: { loan: { userId: m } },
        _count: { _all: true },
        _sum: { principalPaid: true, interestPaid: true, penaltyAssessed: true, penaltyPaid: true, penaltyWaived: true },
      }),
      prisma.loanPenaltyAccrual.groupBy({ by: ['reversedAt'], where: { instalment: { loan: { userId: m } } }, _count: { _all: true }, _sum: { amount: true }, orderBy: { reversedAt: 'asc' } }),
      prisma.eAjoContributionPeriod.aggregate({
        where: { eajoMember: { userId: m } },
        _count: { _all: true },
        _sum: { contributionPaid: true, penaltyAssessed: true, penaltyPaid: true, penaltyWaived: true },
      }),
      prisma.eAjoPenaltyAccrual.aggregate({ where: { period: { eajoMember: { userId: m } }, reversedAt: null }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.savingsLot.aggregate({ where: { savings: { userId: m }, voidedAt: null }, _count: { _all: true }, _sum: { principal: true } }),
      prisma.savingsInterestAccrual.aggregate({ where: { lot: { savings: { userId: m } }, reversedAt: null }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.guaranteeReservation.aggregate({ where: { OR: [{ guarantorId: m }, { applicantId: m }] }, _count: { _all: true }, _sum: { reservedAmount: true } }),
      prisma.recoveryFunding.aggregate({ where: { payerId: m, reversedAt: null }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.walletWithdrawal.groupBy({ by: ['status'], where: { memberId: m }, _count: { _all: true }, _sum: { amount: true }, orderBy: { status: 'asc' } }),
      prisma.paymentSubmission.groupBy({ by: ['status'], where: { memberId: m }, _count: { _all: true }, orderBy: { status: 'asc' } }),
      prisma.savings.findMany({ where: { userId: m }, select: { id: true, status: true, currentBalance: true }, orderBy: { id: 'asc' } }),
    ])
  const loans = await prisma.loan.findMany({ where: { userId: m }, select: { id: true, status: true }, orderBy: { id: 'asc' } })
  const instalmentStatuses = await prisma.loanInstalment.groupBy({ by: ['status'], where: { loan: { userId: m } }, _count: { _all: true }, orderBy: { status: 'asc' } })
  return JSON.parse(
    JSON.stringify({
      lines,
      payments,
      allocations,
      instalments,
      loanPenalties: loanPenalties.map((r) => ({ reversed: r.reversedAt !== null, n: r._count._all, sum: r._sum.amount })),
      eajoPeriods,
      eajoPenalties,
      lots,
      accruals,
      reservations,
      recovery,
      withdrawals,
      submissions,
      savings,
      loans,
      instalmentStatuses,
    }),
  )
}
