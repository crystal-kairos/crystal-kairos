/**
 * Client-safe estimate for a new regular or fixed savings plan (shown on the subscribe form).
 * Plain numbers only (no Prisma), so it can run in the browser. It mirrors the real rules in
 * `savings-interest.ts` (lot interest = principal × rate / 100 × held days / term days) and the
 * schedule in `dates.ts`, assuming every deposit reaches the cooperative on its due date and
 * the plan starts on `startDate`. It is an estimate only: real interest depends on value dates.
 */
import {
  addMonthsClamped,
  diffDays,
  generateDailySavingsDueDates,
  generateMonthlySavingsDueDates,
  generateWeeklySavingsDueDates,
} from '@/lib/domain/dates'

export type EstimateFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY'

export interface SavingsEstimate {
  /** Number of deposits in the plan (1 for a fixed plan). */
  deposits: number
  principal: number
  interest: number
}

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export function estimateRegularSavings(input: {
  amountPerDeposit: number
  ratePercent: number
  durationMonths: number
  frequency: EstimateFrequency
  startDate: string
}): SavingsEstimate | null {
  const { amountPerDeposit, ratePercent, durationMonths, frequency, startDate } = input
  if (!(amountPerDeposit > 0) || !(durationMonths > 0)) return null
  const dueDates =
    frequency === 'DAILY'
      ? generateDailySavingsDueDates(startDate, durationMonths)
      : frequency === 'WEEKLY'
        ? generateWeeklySavingsDueDates(startDate, durationMonths)
        : generateMonthlySavingsDueDates(startDate, durationMonths)
  const maturity = addMonthsClamped(startDate, durationMonths)
  const termDays = Math.max(1, diffDays(startDate, maturity))
  let interest = 0
  for (const due of dueDates) {
    const held = Math.max(0, diffDays(due, maturity))
    interest += ((amountPerDeposit * ratePercent) / 100) * Math.min(held / termDays, 1)
  }
  return {
    deposits: dueDates.length,
    principal: round2(amountPerDeposit * dueDates.length),
    interest: round2(interest),
  }
}
