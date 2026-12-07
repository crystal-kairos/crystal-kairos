/**
 * P5-01 savings invariants (guide P5-01, Rev 2): savings principal liability = balance = Σ un-voided
 * lots − recovered principal; balances never negative; posted interest per lot ≤ lotInterest and
 * = lotInterest at maturity; a reversed deposit voids its lot and its interest; re-running the
 * jobs changes nothing; a plan in WITHDRAWAL_PENDING is never counted as eligible savings.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

import { prisma } from '@/lib/prisma'
import { AdminPermission, LedgerAccountType, SavingsStatus } from '@/generated/prisma/enums'
import { lotInterest } from '@/lib/domain/savings-interest'
import { roundMoney } from '@/lib/domain/money'
import { lagosToday } from '@/lib/domain/dates'
import {
  approveSavingsWithdrawal,
  confirmSavingsWithdrawalPayout,
  requestSavingsWithdrawal,
} from '@/lib/services/savings.service'
import { getMemberEligibleSavingsPrincipal, getMemberUnencumberedSavings } from '@/lib/services/guarantees.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { runSavingsAccrualJob } from '@/lib/jobs/savings-accrual.job'
import { runSavingsMaturityJob } from '@/lib/jobs/maturity.job'
import { runSavingsForfeitureJob } from '@/lib/jobs/savings-forfeiture.job'
import { checkSavings } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import {
  createMember,
  createSavingsProduct,
  createStaff,
  dayOffset,
  depositToSavings,
  ensureOwner,
  newFixture,
  openFundedSavings,
  ownerActor,
  storedFile,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'

const fx = newFixture('savings')
let productId: string
const noNotify = async () => {}

async function runSavingsJobs(memberIds: string[], asOf = lagosToday()) {
  await runSavingsForfeitureJob({ asOf, memberIds, notify: noNotify })
  await runSavingsAccrualJob({ asOf, memberIds, notify: noNotify })
  await runSavingsMaturityJob({ asOf, memberIds, notify: noNotify })
}

async function postedInterest(savingsId: string) {
  const agg = await prisma.journalLine.aggregate({
    where: { accountType: LedgerAccountType.SAVINGS_INTEREST_PAYABLE, accountRefId: savingsId },
    _sum: { debit: true, credit: true },
  })
  return roundMoney((agg._sum.credit ?? 0) as never).minus((agg._sum.debit ?? 0) as never)
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  productId = await createSavingsProduct(fx)
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 savings invariants', { timeout: 90_000 }, () => {
  it('at maturity every live lot has posted exactly lotInterest, and re-running the jobs changes nothing', async () => {
    const member = await createMember(fx, 'mature')
    // A 6-month plan started 200 days ago (matured), topped up twice; one top-up is reversed.
    const { savingsId } = await openFundedSavings(fx, { memberId: member.id, productId, amount: 100000, valueDate: dayOffset(-200), durationMonths: 6 })
    await depositToSavings(fx, { memberId: member.id, savingsId, amount: 33333.33, valueDate: dayOffset(-150) })
    const reversed = await depositToSavings(fx, { memberId: member.id, savingsId, amount: 20000, valueDate: dayOffset(-120) })

    // Interest posted month by month up to 90 days ago: never above lotInterest.
    await runSavingsJobs([member.id], dayOffset(-90))
    expect(await checkSavings(prisma, { memberIds: [member.id] })).toEqual([])

    await reversePayment({ paymentId: reversed.id, reason: 'Duplicate bank credit', actor: ownerActor() })
    const voided = await prisma.savingsLot.findFirstOrThrow({ where: { allocation: { paymentId: reversed.id } }, include: { accruals: true } })
    expect(voided.voidedAt).not.toBeNull()
    expect(voided.accruals.every((a) => a.reversedAt !== null)).toBe(true)

    await runSavingsJobs([member.id])
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: savingsId }, include: { lots: { include: { accruals: { where: { reversedAt: null } } } } } })
    expect(plan.status).toBe(SavingsStatus.MATURED)
    expect(plan.currentBalance.toFixed(2)).toBe('133333.33')
    let expectedTotal = roundMoney(0)
    for (const lot of plan.lots.filter((l) => !l.voidedAt)) {
      const full = roundMoney(
        lotInterest({ principal: lot.principal, ratePercent: plan.ratePercentSnapshot, lotValueDate: lot.valueDate, planStartDate: plan.startDate!, maturityDate: plan.maturityDate! }),
      )
      const posted = lot.accruals.reduce((s, a) => s.plus(a.amount), roundMoney(0))
      expect(posted.toFixed(2)).toBe(full.toFixed(2))
      expectedTotal = expectedTotal.plus(full)
    }
    expect((await postedInterest(savingsId)).toFixed(2)).toBe(expectedTotal.toFixed(2))

    const before = await financialFingerprint([member.id])
    await runSavingsJobs([member.id])
    await runSavingsJobs([member.id], dayOffset(-30)) // a late catch-up for an earlier date
    expect(await financialFingerprint([member.id])).toEqual(before)
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('an early withdrawal pays principal only, reverses posted interest and leaves nothing behind', async () => {
    const member = await createMember(fx, 'early')
    const { savingsId } = await openFundedSavings(fx, { memberId: member.id, productId, amount: 50000, valueDate: dayOffset(-75) })
    await runSavingsJobs([member.id])
    expect((await postedInterest(savingsId)).gt(0)).toBe(true)

    await requestSavingsWithdrawal({ memberId: member.id, savingsId })
    const pending = await prisma.savings.findUniqueOrThrow({ where: { id: savingsId } })
    expect(pending.status).toBe(SavingsStatus.WITHDRAWAL_PENDING)
    // Frozen principal is never eligible to back loans or guarantees.
    expect((await getMemberEligibleSavingsPrincipal(member.id)).toFixed(2)).toBe('0.00')
    expect((await getMemberUnencumberedSavings(member.id)).toFixed(2)).toBe('0.00')

    const a = await createStaff(fx, 'payout-a', [AdminPermission.SAVINGS_PAYOUTS_MANAGE])
    const b = await createStaff(fx, 'payout-b', [AdminPermission.SAVINGS_PAYOUTS_MANAGE])
    await approveSavingsWithdrawal({ savingsId, staff: a })
    const payout = {
      savingsId,
      staff: b,
      valueDate: lagosToday(),
      bankReference: `${fx.prefix}-SAV`,
      evidenceFileId: await storedFile(fx, b.id),
    }
    await confirmSavingsWithdrawalPayout(payout)
    const before = await financialFingerprint([member.id])
    await confirmSavingsWithdrawalPayout(payout).catch(() => undefined) // a replay must not pay twice
    expect(await financialFingerprint([member.id])).toEqual(before)

    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: savingsId } })
    expect(plan.status).toBe(SavingsStatus.WITHDRAWN)
    expect(plan.currentBalance.toFixed(2)).toBe('0.00')
    expect((await postedInterest(savingsId)).toFixed(2)).toBe('0.00')
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('the checks catch a balance that drifts from its lots and ledger (guards the guard)', async () => {
    const member = await createMember(fx, 'drift')
    const { savingsId } = await openFundedSavings(fx, { memberId: member.id, productId, amount: 1000 })
    await prisma.savings.update({ where: { id: savingsId }, data: { currentBalance: { increment: 1 } } })
    const codes = (await checkSavings(prisma, { memberIds: [member.id] })).map((v) => v.code).sort()
    expect(codes).toEqual(['SAVINGS_LEDGER_MISMATCH', 'SAVINGS_LOTS_MISMATCH'])
    await prisma.savings.update({ where: { id: savingsId }, data: { currentBalance: { decrement: 1 } } })
    expect(await checkSavings(prisma, { memberIds: [member.id] })).toEqual([])
  })
})
