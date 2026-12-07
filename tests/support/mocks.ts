/**
 * P5-01: factories for `vi.mock` (use them from a test file through a dynamic import, e.g.
 * `vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig))`).
 * Only provider/global-setting boundaries are mocked; the services and the database are real.
 */
import { Prisma } from '@/generated/prisma/client'

type Orig<T> = () => Promise<T>

/** Loan term rates are global settings; give the suite fixed 3/6-month terms (5 %/month, 0.5 %/day, cap 10 %). */
export async function loanRatePolicy(orig: Orig<typeof import('@/lib/services/rate-policy.service')>) {
  const actual = await orig()
  const rate = (m: number) => ({
    durationMonths: m,
    monthlyInterestPercent: new Prisma.Decimal(5),
    latePenaltyDailyPercent: new Prisma.Decimal('0.5'),
    penaltyCapType: 'PERCENT_OF_PRINCIPAL' as const,
    penaltyCapValue: new Prisma.Decimal(10),
    version: 1,
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
  })
  return {
    ...actual,
    getActiveLoanRateForDuration: async (m: number) => ([3, 6].includes(m) ? rate(m) : null),
    getActiveLoanTermRates: async () => [rate(3), rate(6)],
  }
}

/** The P3-01 profile gate (KYC, passport, next of kin) is covered by its own suite. */
export async function eligibleProfiles(orig: Orig<typeof import('@/lib/services/profile.service')>) {
  const actual = await orig()
  return { ...actual, assertProductEligibility: async () => {} }
}

/** No loan application fee, whatever the global setting says. */
export async function noLoanFee(orig: Orig<typeof import('@/lib/services/society-settings.service')>) {
  const actual = await orig()
  return {
    ...actual,
    getSocietySetting: (async (key: string, fallback?: unknown) =>
      key === 'loanApplicationFee' ? 0 : actual.getSocietySetting(key as never, fallback as never)) as typeof actual.getSocietySetting,
  }
}
