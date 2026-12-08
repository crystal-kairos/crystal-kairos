import { describe, it, expect } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { formatRatePercent, summariseSavingsTermRates } from '@/lib/domain/rate-policy'

const terms = (pairs: Array<[number, number | string]>) =>
  pairs.map(([durationMonths, ratePercent]) => ({ durationMonths, ratePercent }))

describe('UF-08: savings product rate summary', () => {
  it('formats percentages with at most two decimals and no trailing zeros', () => {
    expect(formatRatePercent(12)).toBe('12%')
    expect(formatRatePercent('1.00')).toBe('1%')
    expect(formatRatePercent(new Prisma.Decimal('2.50'))).toBe('2.5%')
    expect(formatRatePercent('6.125')).toBe('6.13%')
    expect(formatRatePercent(0)).toBe('0%')
  })

  it('shows three or more consecutive terms as a range', () => {
    const s = summariseSavingsTermRates(terms(Array.from({ length: 12 }, (_, i) => [i + 1, i + 1])))
    expect(s.text).toBe('1–12 months · 1%–12%')
    expect(s.terms).toHaveLength(12)
  })

  it('lists a few non-consecutive terms', () => {
    expect(summariseSavingsTermRates(terms([[12, '12.00'], [3, '3.00'], [6, '6.00']])).text).toBe(
      '3, 6, 12 months · 3%–12%',
    )
    expect(summariseSavingsTermRates(terms([[6, 5], [7, 6]])).text).toBe('6, 7 months · 5%–6%')
  })

  it('shows many non-consecutive terms as a count and range', () => {
    expect(summariseSavingsTermRates(terms([[1, 1], [2, 2], [3, 3], [6, 6], [12, 12]])).text).toBe(
      '5 terms, 1–12 months · 1%–12%',
    )
  })

  it('shows a single term and equal rates once', () => {
    expect(summariseSavingsTermRates(terms([[1, 4]])).text).toBe('1 month · 4%')
    expect(summariseSavingsTermRates(terms([[3, 5], [6, 5], [9, 5]])).text).toBe('3, 6, 9 months · 5%')
  })

  it('ignores inactive terms and handles no terms', () => {
    const s = summariseSavingsTermRates([
      { durationMonths: 3, ratePercent: 3, isActive: false },
      { durationMonths: 6, ratePercent: 6 },
    ])
    expect(s.text).toBe('6 months · 6%')
    expect(s.terms).toEqual([{ durationMonths: 6, ratePercent: 6 }])
    expect(summariseSavingsTermRates([{ durationMonths: 3, ratePercent: 3, isActive: false }])).toEqual({
      termsLabel: '',
      ratesLabel: '',
      text: 'No terms available',
      terms: [],
    })
  })
})
