import { describe, expect, it } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { SavingsStatus } from '@/generated/prisma/enums'
import {
  applyToComponents,
  computeNoticeDeadline,
  hasHoldExpired,
  hasNoticeDeadlinePassed,
  planLotDeductions,
  planRecoveryWaterfall,
  recoveryCaseIdempotencyKey,
  recoveryExecutionKey,
} from '@/lib/domain/recovery'
import { c7RecoveryWaterfallFixture as C7 } from '../golden/c7-recovery-waterfall.fixture'

const D = (v: string | number) => new Prisma.Decimal(v)
const due = {
  penalty: C7.input.obligation.assessedPenalties,
  interest: C7.input.obligation.interestDue,
  principal: C7.input.obligation.principalDue,
}

describe('P3-06B recovery domain rules', () => {
  it('C7 scenario A: wallet → own savings, guarantor not needed', () => {
    const plan = planRecoveryWaterfall({
      due,
      walletAvailable: C7.input.scenarioA.debtorWallet,
      ownSavingsAvailable: C7.input.scenarioA.debtorSavings,
      guarantorAvailable: C7.input.scenarioA.guarantorSavings,
      includeGuarantorStage: true,
    })
    expect(plan.totalDue.toFixed(2)).toBe(C7.input.obligation.totalDue.toFixed(2))
    expect(plan.wallet.toFixed(2)).toBe(C7.expected.scenarioA.walletDeduction.toFixed(2))
    expect(plan.ownSavings.toFixed(2)).toBe(C7.expected.scenarioA.debtorSavingsDeduction.toFixed(2))
    expect(plan.guarantor.toFixed(2)).toBe(C7.expected.scenarioA.guarantorSavingsDeduction.toFixed(2))
    expect(plan.applied.penalty.toFixed(2)).toBe('24000.00')
    expect(plan.applied.interest.toFixed(2)).toBe('15000.00')
    expect(plan.applied.principal.toFixed(2)).toBe('50000.00')
    expect(plan.residualTotal.toFixed(2)).toBe('0.00')
    // Wallet money goes to penalties first (§2.4 step 6).
    expect(plan.steps[0].applied.penalty.toFixed(2)).toBe('10000.00')
    expect(plan.steps[1].applied.penalty.toFixed(2)).toBe('14000.00')
  })

  it('C7 scenario B: the guarantor stage needs the separate confirmation', () => {
    const base = {
      due,
      walletAvailable: C7.input.scenarioB.debtorWallet,
      ownSavingsAvailable: C7.input.scenarioB.debtorSavings,
      guarantorAvailable: C7.input.scenarioB.guarantorSavings,
    }
    const without = planRecoveryWaterfall({ ...base, includeGuarantorStage: false })
    expect(without.total.toFixed(2)).toBe('40000.00')
    expect(without.guarantor.toFixed(2)).toBe('0.00')
    expect(without.guarantorStagePotential.toFixed(2)).toBe('49000.00')
    expect(without.residualTotal.toFixed(2)).toBe('49000.00')

    const withG = planRecoveryWaterfall({ ...base, includeGuarantorStage: true })
    expect(withG.guarantor.toFixed(2)).toBe(C7.expected.scenarioB.guarantorSavingsDeduction.toFixed(2))
    expect(withG.total.toFixed(2)).toBe(C7.expected.scenarioB.totalRecovered.toFixed(2))
    expect(D(C7.input.scenarioB.guarantorSavings).minus(withG.guarantor).toFixed(2)).toBe(
      C7.expected.scenarioB.remainingGuarantorReservation.toFixed(2),
    )
  })

  it('never goes negative and allows partial amounts', () => {
    const plan = planRecoveryWaterfall({
      due,
      walletAvailable: -50,
      ownSavingsAvailable: 0,
      guarantorAvailable: 0,
      includeGuarantorStage: true,
    })
    expect(plan.total.toFixed(2)).toBe('0.00')
    expect(plan.steps).toHaveLength(0)
    expect(plan.residualTotal.toFixed(2)).toBe('89000.00')
  })

  it('applies money penalties → interest → principal (C2 last bullet)', () => {
    const r = applyToComponents(20000, { penalty: D(3000), interest: D(15000), principal: D(50000) })
    expect(r.applied.penalty.toFixed(2)).toBe('3000.00')
    expect(r.applied.interest.toFixed(2)).toBe('15000.00')
    expect(r.applied.principal.toFixed(2)).toBe('2000.00')
    expect(r.unused.toFixed(2)).toBe('0.00')
  })

  it('takes matured plans first, then the newest active lots; skips frozen plans', () => {
    const lots = [
      { lotId: 'a-old', savingsId: 'A', planStatus: SavingsStatus.ACTIVE, valueDate: '2026-01-01', remaining: 50000 },
      { lotId: 'a-new', savingsId: 'A', planStatus: SavingsStatus.ACTIVE, valueDate: '2026-04-01', remaining: 20000 },
      { lotId: 'm', savingsId: 'M', planStatus: SavingsStatus.MATURED, valueDate: '2025-01-01', remaining: 10000 },
      { lotId: 'w', savingsId: 'W', planStatus: SavingsStatus.WITHDRAWAL_PENDING, valueDate: '2026-05-01', remaining: 99999 },
    ]
    const d = planLotDeductions(lots, 45000)
    expect(d.map((x) => [x.lotId, x.amount.toFixed(2), x.forfeitsInterest])).toEqual([
      ['m', '10000.00', false],
      ['a-new', '20000.00', true],
      ['a-old', '15000.00', true],
    ])
  })

  it('computes the notice deadline and when it has passed (A-10)', () => {
    expect(computeNoticeDeadline('2027-02-25', 7)).toBe('2027-03-04')
    expect(hasNoticeDeadlinePassed('2027-03-04', '2027-03-04')).toBe(false)
    expect(hasNoticeDeadlinePassed('2027-03-04', '2027-03-05')).toBe(true)
    expect(hasHoldExpired(null, '2027-03-05')).toBe(false)
    expect(hasHoldExpired('2027-03-05', '2027-03-05')).toBe(false)
    expect(hasHoldExpired('2027-03-05', '2027-03-06')).toBe(true)
    expect(() => computeNoticeDeadline('2027-02-25', -1)).toThrow()
  })

  it('uses the guide idempotency keys', () => {
    expect(recoveryCaseIdempotencyKey('LOAN_INSTALMENT', 'i1')).toBe('recovery-case:LOAN_INSTALMENT:i1')
    expect(recoveryExecutionKey('c1', 2)).toBe('recovery:c1:2')
  })
})
