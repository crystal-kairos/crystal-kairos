import { describe, expect, it } from 'vitest'
import { PenaltyCapType } from '@/generated/prisma/enums'
import { splitSettlementAmount, validatePayeePercentages } from '@/lib/domain/settlement'
import { planLoanPenaltyLateness } from '@/lib/domain/lateness'

describe('P3-11 — settlement rules (Unit)', () => {
  describe('validatePayeePercentages', () => {
    it('accepts shares that total exactly 100%', () => {
      expect(validatePayeePercentages(['60', '30', '10']).ok).toBe(true)
      expect(validatePayeePercentages(['33.33', '33.33', '33.34']).ok).toBe(true)
      expect(validatePayeePercentages([100]).ok).toBe(true)
    })

    it('refuses no payees, a zero or negative share, more than 100% and totals other than 100%', () => {
      expect(validatePayeePercentages([])).toMatchObject({ ok: false })
      expect(validatePayeePercentages(['0', '100'])).toMatchObject({ ok: false })
      expect(validatePayeePercentages(['-10', '110'])).toMatchObject({ ok: false })
      expect(validatePayeePercentages(['101'])).toMatchObject({ ok: false })
      const under = validatePayeePercentages(['60', '30'])
      expect(under).toMatchObject({ ok: false })
      expect(under.total.toFixed(2)).toBe('90.00')
      expect(validatePayeePercentages(['33.33', '33.33', '33.33'])).toMatchObject({ ok: false })
    })
  })

  describe('splitSettlementAmount', () => {
    it('splits by percentage to the kobo and gives the rounding difference to the last payee', () => {
      const parts = splitSettlementAmount('100000.01', ['33.33', '33.33', '33.34'])
      expect(parts.map((p) => p.toFixed(2))).toEqual(['33330.00', '33330.00', '33340.01'])
      expect(parts.reduce((s, p) => s.plus(p), parts[0].minus(parts[0])).toFixed(2)).toBe('100000.01')
    })

    it('handles one payee and an empty list', () => {
      expect(splitSettlementAmount('5000', ['100']).map((p) => p.toFixed(2))).toEqual(['5000.00'])
      expect(splitSettlementAmount('5000', [])).toEqual([])
    })
  })

  describe('penalty stop date (A-16)', () => {
    const base = {
      disbursedPrincipal: 300000,
      dailyRatePercent: 0.5,
      capType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      capValue: 10,
      instalments: [{ id: 'inst-1', instalmentNumber: 1, dueDate: '2026-02-01', principalDue: 30000, interestDue: 8700 }],
      activeAllocations: [],
    }

    it('accrues no penalty on or after the event date', () => {
      // First penalty day 2026-02-09; event 2026-02-12 → only 9, 10, 11 Feb.
      const plan = planLoanPenaltyLateness({ ...base, asOf: '2026-03-15', existingAccruals: [], penaltyStopDate: '2026-02-12' })
      expect(plan.toAccrue.map((a) => a.penaltyDate)).toEqual(['2026-02-09', '2026-02-10', '2026-02-11'])
      expect(plan.finalPenaltiesAssessedNet.toNumber()).toBe(4500)
    })

    it('reverses accruals dated on or after the event date with the settlement reason', () => {
      const existingAccruals = ['2026-02-09', '2026-02-10', '2026-02-11', '2026-02-12'].map((d, i) => ({
        id: `acc-${i}`,
        loanInstalmentId: 'inst-1',
        penaltyDate: d,
        amount: 1500,
        reversedAt: null,
        journalEntryId: `je-${i}`,
      }))
      const plan = planLoanPenaltyLateness({ ...base, asOf: '2026-02-12', existingAccruals, penaltyStopDate: '2026-02-11' })
      expect(plan.toReverse.map((r) => [r.accrualId, r.reason])).toEqual([
        ['acc-2', 'SETTLEMENT_EVENT_DATE'],
        ['acc-3', 'SETTLEMENT_EVENT_DATE'],
      ])
      expect(plan.toAccrue).toHaveLength(0)
    })

    it('an event date before the first penalty day means no penalty at all', () => {
      const plan = planLoanPenaltyLateness({ ...base, asOf: '2026-03-15', existingAccruals: [], penaltyStopDate: '2026-02-05' })
      expect(plan.toAccrue).toHaveLength(0)
    })
  })
})
