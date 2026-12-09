import { Prisma } from '@/generated/prisma/client'
import { PenaltyCapType } from '@/generated/prisma/enums'
import { parseDateOnly, toLagosDateString, isBefore } from '@/lib/domain/dates'

export interface LoanTermRateInput {
  durationMonths: number
  monthlyInterestPercent: Prisma.Decimal | number | string
  latePenaltyDailyPercent: Prisma.Decimal | number | string
  penaltyCapType: PenaltyCapType
  penaltyCapValue: Prisma.Decimal | number | string
  effectiveFrom: Date | string
  effectiveTo?: Date | string | null
}

export interface ValidatedLoanTermRate {
  durationMonths: number
  monthlyInterestPercent: Prisma.Decimal
  latePenaltyDailyPercent: Prisma.Decimal
  penaltyCapType: PenaltyCapType
  penaltyCapValue: Prisma.Decimal
  effectiveFrom: Date
  effectiveTo: Date | null
}

/**
 * Validates loan term rate input according to D-05 and PR P2-05 rules:
 * - durationMonths must be an integer between 1 and 12
 * - monthlyInterestPercent must be non-negative
 * - latePenaltyDailyPercent must be non-negative
 * - penaltyCapType is required
 * - penaltyCapValue must be strictly greater than 0
 * - effectiveFrom is required
 * - if effectiveTo is provided, effectiveTo must be on or after effectiveFrom
 */
export function validateLoanTermRateInput(input: LoanTermRateInput): ValidatedLoanTermRate {
  if (
    !Number.isInteger(input.durationMonths) ||
    input.durationMonths < 1 ||
    input.durationMonths > 12
  ) {
    throw new Error('durationMonths must be an integer between 1 and 12')
  }

  const monthlyInterest = new Prisma.Decimal(input.monthlyInterestPercent)
  if (monthlyInterest.isNegative()) {
    throw new Error('monthlyInterestPercent cannot be negative')
  }

  const lateDaily = new Prisma.Decimal(input.latePenaltyDailyPercent)
  if (lateDaily.isNegative()) {
    throw new Error('latePenaltyDailyPercent cannot be negative')
  }

  if (
    input.penaltyCapType !== PenaltyCapType.PERCENT_OF_PRINCIPAL &&
    input.penaltyCapType !== PenaltyCapType.FIXED_AMOUNT
  ) {
    throw new Error('penaltyCapType is mandatory and must be PERCENT_OF_PRINCIPAL or FIXED_AMOUNT')
  }

  const capValue = new Prisma.Decimal(input.penaltyCapValue)
  if (capValue.lte(0)) {
    throw new Error('penaltyCapValue must be strictly greater than 0')
  }

  const effFrom = parseDateOnly(input.effectiveFrom)
  const effTo = input.effectiveTo ? parseDateOnly(input.effectiveTo) : null

  if (effTo && isBefore(effTo, effFrom)) {
    throw new Error('effectiveTo cannot precede effectiveFrom')
  }

  return {
    durationMonths: input.durationMonths,
    monthlyInterestPercent: monthlyInterest,
    latePenaltyDailyPercent: lateDaily,
    penaltyCapType: input.penaltyCapType,
    penaltyCapValue: capValue,
    effectiveFrom: effFrom,
    effectiveTo: effTo,
  }
}

/**
 * Validates that a new rate range does not overlap with existing versions for the same duration.
 */
export function assertNoRateOverlap(
  existingRates: Array<{
    id?: string
    durationMonths: number
    effectiveFrom: Date | string
    effectiveTo?: Date | string | null
  }>,
  candidate: {
    id?: string
    durationMonths: number
    effectiveFrom: Date | string
    effectiveTo?: Date | string | null
  }
): void {
  const candFrom = parseDateOnly(candidate.effectiveFrom).getTime()
  const candTo = candidate.effectiveTo ? parseDateOnly(candidate.effectiveTo).getTime() : Infinity

  for (const existing of existingRates) {
    if (existing.id && candidate.id && existing.id === candidate.id) {
      continue
    }
    if (existing.durationMonths !== candidate.durationMonths) {
      continue
    }

    const exFrom = parseDateOnly(existing.effectiveFrom).getTime()
    const exTo = existing.effectiveTo ? parseDateOnly(existing.effectiveTo).getTime() : Infinity

    // Overlap condition: startA <= endB and startB <= endA
    if (candFrom <= exTo && exFrom <= candTo) {
      throw new Error(
        `Rate overlap detected for ${candidate.durationMonths} months between ` +
          `[${toLagosDateString(candidate.effectiveFrom)} .. ${candidate.effectiveTo ? toLagosDateString(candidate.effectiveTo) : 'open'}] ` +
          `and [${toLagosDateString(existing.effectiveFrom)} .. ${existing.effectiveTo ? toLagosDateString(existing.effectiveTo) : 'open'}]`
      )
    }
  }
}

/**
 * Resolves active loan rate for a given duration as of a target date.
 */
export function resolveActiveLoanRate<
  T extends {
    durationMonths: number
    effectiveFrom: Date | string
    effectiveTo?: Date | string | null
    version: number
  }
>(rates: T[], durationMonths: number, asOfDate: Date | string = new Date()): T | null {
  const asOf = parseDateOnly(asOfDate).getTime()

  const matching = rates.filter((r) => {
    if (r.durationMonths !== durationMonths) return false
    const fromTime = parseDateOnly(r.effectiveFrom).getTime()
    const toTime = r.effectiveTo ? parseDateOnly(r.effectiveTo).getTime() : Infinity
    return fromTime <= asOf && asOf <= toTime
  })

  if (matching.length === 0) return null
  // Return the one with the highest version
  matching.sort((a, b) => b.version - a.version)
  return matching[0]
}

/**
 * Formats a list of savings product term rates into the canonical display string (§2.5).
 * e.g. "12.00% (6M) / 24.00% (12M)"
 */
export function formatSavingsProductRatesDisplay(
  rates: Array<{
    durationMonths: number
    ratePercent: Prisma.Decimal | number | string
    isActive?: boolean
  }>
): string {
  const active = rates.filter((r) => r.isActive !== false)
  if (active.length === 0) {
    return 'Flexible Rates'
  }

  active.sort((a, b) => a.durationMonths - b.durationMonths)

  return active
    .map((r) => {
      const pct = new Prisma.Decimal(r.ratePercent).toFixed(2)
      return `${pct}% (${r.durationMonths}M)`
    })
    .join(' / ')
}

/** UF-08: short summary of a savings product's terms and rates, for product cards. */
export interface SavingsRateSummary {
  /** e.g. "1–12 months" or "3, 6, 12 months"; empty when no term is offered. */
  termsLabel: string
  /** e.g. "1%–12%" or "6.5%"; empty when no term is offered. */
  ratesLabel: string
  /** termsLabel and ratesLabel joined with " · ", or "No terms available". */
  text: string
  /** Offered terms in month order, with plain-number rates (safe to pass to the browser). */
  terms: Array<{ durationMonths: number; ratePercent: number }>
}

/** How many terms are listed one by one before a non-contiguous set is shown as a range. */
const MAX_LISTED_TERMS = 4

/** Formats a percentage with at most two decimals and no trailing zeros: 12 → "12%", 2.5 → "2.5%". */
export function formatRatePercent(value: Prisma.Decimal | number | string): string {
  const fixed = new Prisma.Decimal(value).toFixed(2)
  return `${fixed.replace(/\.?0+$/, '')}%`
}

/**
 * Summarises the active term rates of a savings product (UF-08), instead of the long stored
 * `rates` string:
 * - three or more consecutive terms → a range: "1–12 months · 1%–12%";
 * - otherwise up to four terms → the list itself: "3, 6, 12 months · 3%–12%";
 * - more, non-consecutive terms → "5 terms, 1–12 months · …".
 * Equal lowest and highest rates are shown once ("6 months · 5%"). Inactive terms are ignored.
 */
export function summariseSavingsTermRates(
  rates: Array<{
    durationMonths: number
    ratePercent: Prisma.Decimal | number | string
    isActive?: boolean
  }>,
): SavingsRateSummary {
  const active = rates
    .filter((r) => r.isActive !== false)
    .map((r) => ({ durationMonths: r.durationMonths, rate: new Prisma.Decimal(r.ratePercent) }))
    .sort((a, b) => a.durationMonths - b.durationMonths)

  // One entry per term: if a term appears twice, the last one given wins.
  const byMonth = new Map<number, Prisma.Decimal>()
  for (const r of active) byMonth.set(r.durationMonths, r.rate)
  const months = [...byMonth.keys()]

  if (months.length === 0) {
    return { termsLabel: '', ratesLabel: '', text: 'No terms available', terms: [] }
  }

  const first = months[0]
  const last = months[months.length - 1]
  const consecutive = last - first === months.length - 1
  const unit = (n: number) => (n === 1 ? 'month' : 'months')

  let termsLabel: string
  if (months.length === 1) {
    termsLabel = `${first} ${unit(first)}`
  } else if (consecutive && months.length >= 3) {
    termsLabel = `${first}–${last} months`
  } else if (months.length <= MAX_LISTED_TERMS) {
    termsLabel = `${months.join(', ')} months`
  } else {
    termsLabel = `${months.length} terms, ${first}–${last} months`
  }

  const values = [...byMonth.values()]
  const min = values.reduce((a, b) => (b.lt(a) ? b : a))
  const max = values.reduce((a, b) => (b.gt(a) ? b : a))
  const ratesLabel = min.eq(max)
    ? formatRatePercent(min)
    : `${formatRatePercent(min)}–${formatRatePercent(max)}`

  return {
    termsLabel,
    ratesLabel,
    text: `${termsLabel} · ${ratesLabel}`,
    terms: months.map((m) => ({ durationMonths: m, ratePercent: byMonth.get(m)!.toNumber() })),
  }
}
