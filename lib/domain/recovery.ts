/**
 * Pure recovery rules (P3-06B, §2.4, D-06, Appendix C7).
 *
 * Nothing here touches the database: the service (`lib/services/recovery.service.ts`) loads the
 * balances, calls these functions and writes the result. All money is `Prisma.Decimal`.
 */
import { Prisma } from '@/generated/prisma/client'
import { RecoveryCaseStatus, SavingsStatus } from '@/generated/prisma/enums'
import { addDays, formatDateOnly, isBefore, parseDateOnly } from '@/lib/domain/dates'
import { roundMoney, toDecimal, type DecimalValue } from '@/lib/domain/money'

const ZERO = new Prisma.Decimal(0)

/** Statuses in which a case is still open (recovery may still happen). */
export const RECOVERY_OPEN_STATUSES: readonly RecoveryCaseStatus[] = [
  RecoveryCaseStatus.ELIGIBLE,
  RecoveryCaseStatus.NOTICE_ISSUED,
  RecoveryCaseStatus.READY_FOR_EXECUTION,
  RecoveryCaseStatus.ON_HOLD,
  RecoveryCaseStatus.EXECUTED,
]

export const RECOVERY_CLOSED_STATUSES: readonly RecoveryCaseStatus[] = [
  RecoveryCaseStatus.CLOSED_PAID,
  RecoveryCaseStatus.CLOSED_WAIVED,
  RecoveryCaseStatus.CLOSED_WRITTEN_OFF,
]

/** Statuses from which an execution may be approved (a second attempt follows a partial one). */
export const RECOVERY_EXECUTABLE_STATUSES: readonly RecoveryCaseStatus[] = [
  RecoveryCaseStatus.READY_FOR_EXECUTION,
  RecoveryCaseStatus.EXECUTED,
]

export function isRecoveryCaseOpen(status: RecoveryCaseStatus): boolean {
  return RECOVERY_OPEN_STATUSES.includes(status)
}

export function recoveryCaseIdempotencyKey(obligationType: string, obligationId: string): string {
  return `recovery-case:${obligationType}:${obligationId}`
}

export function recoveryExecutionKey(caseId: string, attemptNumber: number): string {
  return `recovery:${caseId}:${attemptNumber}`
}

/** Final-notice deadline: the notice date plus `finalNoticeDays` (A-10, default 7). */
// ASSUMPTION A-10: finalNoticeDays is a society setting (default 7).
export function computeNoticeDeadline(noticeDate: Date | string, finalNoticeDays: number): string {
  if (!Number.isInteger(finalNoticeDays) || finalNoticeDays < 0) {
    throw new Error('finalNoticeDays must be a non-negative whole number.')
  }
  return formatDateOnly(addDays(noticeDate, finalNoticeDays))
}

/**
 * The deadline is the last day the member can still pay; the case becomes ready for execution on
 * the day after it ("when the deadline passes", §2.4 step 3).
 */
export function hasNoticeDeadlinePassed(deadline: Date | string, today: Date | string): boolean {
  return isBefore(deadline, today)
}

/** An on-hold case with an until-date is released on the day after that date. */
export function hasHoldExpired(holdUntil: Date | string | null | undefined, today: Date | string): boolean {
  if (!holdUntil) return false
  return isBefore(holdUntil, today)
}

export interface ComponentAmounts {
  penalty: Prisma.Decimal
  interest: Prisma.Decimal
  principal: Prisma.Decimal
}

export function zeroComponents(): ComponentAmounts {
  return { penalty: ZERO, interest: ZERO, principal: ZERO }
}

export function totalOf(c: ComponentAmounts): Prisma.Decimal {
  return roundMoney(c.penalty.plus(c.interest).plus(c.principal))
}

/**
 * Applies `amount` to `due` in the order penalties → interest → principal (§2.4 step 6, §2.10).
 * Returns what was applied and what is still due.
 */
export function applyToComponents(
  amount: DecimalValue,
  due: ComponentAmounts,
): { applied: ComponentAmounts; remaining: ComponentAmounts; unused: Prisma.Decimal } {
  let left = roundMoney(Prisma.Decimal.max(ZERO, toDecimal(amount)))
  const applied = zeroComponents()
  const remaining = { ...due }
  for (const key of ['penalty', 'interest', 'principal'] as const) {
    const take = Prisma.Decimal.min(left, Prisma.Decimal.max(ZERO, remaining[key]))
    applied[key] = roundMoney(take)
    remaining[key] = roundMoney(remaining[key].minus(take))
    left = left.minus(take)
  }
  return { applied, remaining, unused: roundMoney(left) }
}

export type RecoveryStepSource = 'WALLET' | 'OWN_SAVINGS' | 'GUARANTOR_SAVINGS'

export interface RecoveryStepPlan {
  source: RecoveryStepSource
  amount: Prisma.Decimal
  /** How this step's money is applied to the obligation. */
  applied: ComponentAmounts
}

export interface RecoveryWaterfallInput {
  due: ComponentAmounts
  walletAvailable: DecimalValue
  ownSavingsAvailable: DecimalValue
  /** min(reservation attached to this obligation, guarantor's savings not reserved elsewhere). */
  guarantorAvailable: DecimalValue
  /** The approver ticked the separate guarantor-stage confirmation. */
  includeGuarantorStage: boolean
}

export interface RecoveryWaterfallPlan {
  totalDue: Prisma.Decimal
  steps: RecoveryStepPlan[]
  wallet: Prisma.Decimal
  ownSavings: Prisma.Decimal
  guarantor: Prisma.Decimal
  total: Prisma.Decimal
  applied: ComponentAmounts
  residual: ComponentAmounts
  residualTotal: Prisma.Decimal
  /** Amount the guarantor stage would take if confirmed (0 when not needed or unavailable). */
  guarantorStagePotential: Prisma.Decimal
}

/**
 * The recovery waterfall (§2.4 step 5, C7): available wallet credit → the debtor's own savings
 * principal → only when the own savings are exhausted and the approver confirmed the guarantor
 * stage, the guarantor's savings up to this obligation's reservation. Never negative; partial
 * amounts are allowed and the residual stays due.
 */
export function planRecoveryWaterfall(input: RecoveryWaterfallInput): RecoveryWaterfallPlan {
  const clamp = (v: DecimalValue) => roundMoney(Prisma.Decimal.max(ZERO, toDecimal(v)))
  const due: ComponentAmounts = {
    penalty: clamp(input.due.penalty),
    interest: clamp(input.due.interest),
    principal: clamp(input.due.principal),
  }
  const totalDue = totalOf(due)

  let remaining = due
  const steps: RecoveryStepPlan[] = []
  const take = (source: RecoveryStepSource, available: Prisma.Decimal) => {
    const amount = Prisma.Decimal.min(available, totalOf(remaining))
    if (amount.lte(0)) return ZERO
    const res = applyToComponents(amount, remaining)
    remaining = res.remaining
    steps.push({ source, amount: roundMoney(amount), applied: res.applied })
    return roundMoney(amount)
  }

  const wallet = take('WALLET', clamp(input.walletAvailable))
  const ownSavings = take('OWN_SAVINGS', clamp(input.ownSavingsAvailable))
  // The guarantor stage applies only when step 2 is exhausted (C7 variant).
  const guarantorStagePotential = roundMoney(
    Prisma.Decimal.min(clamp(input.guarantorAvailable), totalOf(remaining)),
  )
  const guarantor = input.includeGuarantorStage
    ? take('GUARANTOR_SAVINGS', clamp(input.guarantorAvailable))
    : ZERO

  const total = roundMoney(wallet.plus(ownSavings).plus(guarantor))
  const applied: ComponentAmounts = {
    penalty: roundMoney(due.penalty.minus(remaining.penalty)),
    interest: roundMoney(due.interest.minus(remaining.interest)),
    principal: roundMoney(due.principal.minus(remaining.principal)),
  }
  return {
    totalDue,
    steps,
    wallet,
    ownSavings,
    guarantor,
    total,
    applied,
    residual: remaining,
    residualTotal: totalOf(remaining),
    guarantorStagePotential,
  }
}

export interface RecoverableLot {
  lotId: string
  savingsId: string
  planStatus: SavingsStatus
  valueDate: Date | string
  createdAt?: Date | string
  /** Lot principal not yet used by an earlier recovery. */
  remaining: DecimalValue
}

export interface LotDeduction {
  lotId: string
  savingsId: string
  amount: Prisma.Decimal
  /** True when the plan is still before maturity: the lot loses its accrued interest (§2.5). */
  forfeitsInterest: boolean
}

/**
 * Picks the savings principal to recover, lot by lot (§2.4 step 5.2):
 * matured plans first (their interest is already earned, so nothing is forfeited), then lots of
 * active plans from the newest value date backwards (they have earned the least interest).
 * Only ACTIVE and MATURED plans are used; a plan with a withdrawal pending is frozen.
 */
// ASSUMPTION OQ-20: lot order for recovery (matured plans first, then newest active lots).
export function planLotDeductions(lots: RecoverableLot[], amount: DecimalValue): LotDeduction[] {
  let left = roundMoney(Prisma.Decimal.max(ZERO, toDecimal(amount)))
  const usable = lots
    .filter(
      (l) =>
        (l.planStatus === SavingsStatus.MATURED || l.planStatus === SavingsStatus.ACTIVE) &&
        toDecimal(l.remaining).gt(0),
    )
    .sort((a, b) => {
      const am = a.planStatus === SavingsStatus.MATURED ? 0 : 1
      const bm = b.planStatus === SavingsStatus.MATURED ? 0 : 1
      if (am !== bm) return am - bm
      const av = parseDateOnly(a.valueDate).getTime()
      const bv = parseDateOnly(b.valueDate).getTime()
      if (am === 0 && av !== bv) return av - bv // matured: oldest first (deterministic)
      if (av !== bv) return bv - av // active: newest first
      const ac = a.createdAt ? new Date(a.createdAt).getTime() : 0
      const bc = b.createdAt ? new Date(b.createdAt).getTime() : 0
      return bc - ac || a.lotId.localeCompare(b.lotId)
    })

  const result: LotDeduction[] = []
  for (const lot of usable) {
    if (left.lte(0)) break
    const takeAmount = Prisma.Decimal.min(left, roundMoney(lot.remaining))
    if (takeAmount.lte(0)) continue
    result.push({
      lotId: lot.lotId,
      savingsId: lot.savingsId,
      amount: roundMoney(takeAmount),
      forfeitsInterest: lot.planStatus === SavingsStatus.ACTIVE,
    })
    left = left.minus(takeAmount)
  }
  return result
}

/** Sum of the recoverable principal of a member's lots. */
export function recoverableLotTotal(lots: RecoverableLot[]): Prisma.Decimal {
  return roundMoney(
    lots
      .filter((l) => l.planStatus === SavingsStatus.MATURED || l.planStatus === SavingsStatus.ACTIVE)
      .reduce((s, l) => s.plus(Prisma.Decimal.max(ZERO, toDecimal(l.remaining))), ZERO),
  )
}
