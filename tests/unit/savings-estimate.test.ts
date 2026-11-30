import { describe, expect, it } from 'vitest'
import { estimateRegularSavings } from '@/lib/domain/savings-estimate'
import {
  addMonthsClamped,
  generateDailySavingsDueDates,
  generateMonthlySavingsDueDates,
  generateWeeklySavingsDueDates,
} from '@/lib/domain/dates'
import { lotInterest } from '@/lib/domain/savings-interest'

/** Same total computed with the posting rules (Decimal), for comparison. */
function viaLotInterest(amount: number, rate: number, months: number, dues: Date[], start: string) {
  const maturity = addMonthsClamped(start, months)
  return dues
    .reduce(
      (sum, d) =>
        sum + lotInterest({ principal: amount, ratePercent: rate, lotValueDate: d, planStartDate: start, maturityDate: maturity }).toNumber(),
      0,
    )
}

describe('estimateRegularSavings', () => {
  const start = '2027-01-15'
  it.each([
    ['MONTHLY', generateMonthlySavingsDueDates],
    ['WEEKLY', generateWeeklySavingsDueDates],
    ['DAILY', generateDailySavingsDueDates],
  ] as const)('%s matches the lot-interest rule on the real schedule', (frequency, gen) => {
    const dues = gen(start, 6)
    const est = estimateRegularSavings({ amountPerDeposit: 1000, ratePercent: 12, durationMonths: 6, frequency, startDate: start })!
    expect(est.deposits).toBe(dues.length)
    expect(est.principal).toBe(1000 * dues.length)
    expect(est.interest).toBeCloseTo(viaLotInterest(1000, 12, 6, dues, start), 2)
    expect(est.interest).toBeGreaterThan(0)
  })

  it('gives daily and weekly plans an estimate (not only monthly)', () => {
    const weekly = estimateRegularSavings({ amountPerDeposit: 500, ratePercent: 10, durationMonths: 3, frequency: 'WEEKLY', startDate: start })
    const daily = estimateRegularSavings({ amountPerDeposit: 100, ratePercent: 10, durationMonths: 3, frequency: 'DAILY', startDate: start })
    expect(weekly?.deposits).toBe(13)
    expect(daily?.deposits).toBe(90)
  })

  it('returns null without an amount or term', () => {
    expect(estimateRegularSavings({ amountPerDeposit: 0, ratePercent: 12, durationMonths: 6, frequency: 'DAILY', startDate: start })).toBeNull()
    expect(estimateRegularSavings({ amountPerDeposit: 100, ratePercent: 12, durationMonths: 0, frequency: 'DAILY', startDate: start })).toBeNull()
  })
})
