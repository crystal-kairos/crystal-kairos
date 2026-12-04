/**
 * Pure settlement rules (P3-11, §2.13 rule 5).
 */
import { Prisma } from '@/generated/prisma/client'
import { roundMoney, toDecimal, type DecimalValue } from '@/lib/domain/money'

const HUNDRED = new Prisma.Decimal(100)

/** Payee shares must each be > 0 and ≤ 100 and total exactly 100.00%. */
export function validatePayeePercentages(
  percentages: readonly DecimalValue[],
): { ok: true; total: Prisma.Decimal } | { ok: false; total: Prisma.Decimal; message: string } {
  const values = percentages.map((p) => roundMoney(p))
  const total = values.reduce((s, p) => s.plus(p), new Prisma.Decimal(0))
  if (values.length === 0) return { ok: false, total, message: 'Add at least one payee.' }
  if (values.some((p) => p.lte(0) || p.gt(HUNDRED))) {
    return { ok: false, total, message: 'Each share must be more than 0% and at most 100%.' }
  }
  if (!total.equals(HUNDRED)) {
    return { ok: false, total, message: `The shares add up to ${total.toFixed(2)}%; they must total exactly 100%.` }
  }
  return { ok: true, total }
}

/**
 * Splits the net amount by percentage, rounded to kobo; the rounding difference goes to the last
 * payee so the parts always add up to the net amount exactly.
 */
export function splitSettlementAmount(net: DecimalValue, percentages: readonly DecimalValue[]): Prisma.Decimal[] {
  const total = roundMoney(net)
  if (percentages.length === 0) return []
  const parts: Prisma.Decimal[] = []
  let allocated = new Prisma.Decimal(0)
  for (let i = 0; i < percentages.length - 1; i++) {
    const part = roundMoney(total.mul(toDecimal(percentages[i])).div(HUNDRED))
    parts.push(part)
    allocated = allocated.plus(part)
  }
  parts.push(total.minus(allocated))
  return parts
}
