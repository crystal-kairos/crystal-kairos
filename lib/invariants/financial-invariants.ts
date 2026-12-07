/**
 * P5-01: financial invariants (guide P5-01 + Revision 2 additions, hand-over notes P3-03 … P4-04).
 *
 * Each check reads the database and returns violations; none of them writes. Pass `memberIds`
 * to check only what belongs to those members (integration tests share one local database with
 * other suites, some of which create deliberately inconsistent rows), or leave it out to check
 * the whole database (`pnpm invariants:check`, an operations check before/after a release).
 *
 * The rules are stated against the ledger and the product tables written by the services:
 * - every journal entry balances; a reversal is the exact inverse of its original;
 * - every payment has exactly one journal entry whose total equals the payment, and its
 *   allocations add up to it; a reversed payment has no ACTIVE allocation;
 * - wallets (total and available) are never negative;
 * - savings balance = ledger principal liability = un-voided lots − recovered principal;
 *   posted interest per lot ≤ lotInterest (= lotInterest at maturity);
 * - loan instalment / e-ajo period paid amounts = their ACTIVE allocations, never more than due;
 *   penalties assessed = un-reversed accruals ≤ cap; loan receivable principal = what is still owed;
 * - e-ajo payout figures follow §2.8; no ELIGIBLE payout with the payout month unpaid;
 * - guarantee reservations never exceed the guarantor's eligible savings (unless a capacity alert
 *   is open); no member-initiated savings withdrawal while a loan holds the lien;
 * - no recovery executed without notice, readiness and dual control;
 * - settlement, suspense and bank-posting ledgers agree with their case/deposit/posting rows.
 */
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AllocationStatus,
  AllocationTargetType,
  BankStatementPostingStatus,
  GuaranteeState,
  LedgerAccountType,
  LoanStatus,
  PaymentComponentType,
  PaymentPeriodStatus,
  PaymentStatus,
  PenaltyCapType,
  RecoveryActionType,
  SavingsStatus,
  SavingsWithdrawalKind,
  SettlementCaseStatus,
  SettlementPayeeStatus,
  StaffTaskStatus,
  UnidentifiedDepositStatus,
  UserRole,
} from '@/generated/prisma/enums'
import { roundMoney, toDecimal } from '@/lib/domain/money'
import { lotInterest } from '@/lib/domain/savings-interest'
import { calculatePenaltyCap } from '@/lib/domain/penalty-calculation'
import { calculateEAjoPayout } from '@/lib/domain/eajo-payout'
import { ACTIVE_LOAN_LIEN_STATUSES } from '@/lib/domain/capacity'

type Db = typeof prisma
type D = Prisma.Decimal

const ZERO = new Prisma.Decimal(0)
const sum = (values: Array<D | number | string | null | undefined>): D =>
  values.reduce<D>((acc, v) => (v === null || v === undefined ? acc : acc.plus(toDecimal(v))), ZERO)
const money = (v: D) => v.toFixed(2)

export interface InvariantScope {
  /** Only check rows that belong to these members (and the journal entries touching them). */
  memberIds?: string[]
  /** Unidentified deposits to check (suspense); all when no member scope is given. */
  depositIds?: string[]
  /** Bank statement postings to check; all when no member scope is given. */
  bankPostingIds?: string[]
}

export interface InvariantViolation {
  code: string
  message: string
  ref?: string
}

export interface FinancialInvariantResult {
  passed: boolean
  violations: InvariantViolation[]
}

type Check = (db: Db, scope: InvariantScope) => Promise<InvariantViolation[]>

const memberFilter = (scope: InvariantScope) => (scope.memberIds ? { in: scope.memberIds } : undefined)
const isGlobal = (scope: InvariantScope) => scope.memberIds === undefined

// ---------------------------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------------------------

async function scopedJournalEntryIds(db: Db, scope: InvariantScope): Promise<string[] | undefined> {
  if (isGlobal(scope)) return undefined
  const lines = await db.journalLine.findMany({
    where: { memberId: memberFilter(scope) },
    select: { journalEntryId: true },
    distinct: ['journalEntryId'],
  })
  return lines.map((l) => l.journalEntryId)
}

/** Every journal entry: ≥ 2 one-sided, non-negative lines; total debits = total credits. */
export const checkJournalEntriesBalance: Check = async (db, scope) => {
  const ids = await scopedJournalEntryIds(db, scope)
  const entries = await db.journalEntry.findMany({
    where: ids ? { id: { in: ids } } : undefined,
    select: { id: true, idempotencyKey: true, lines: { select: { debit: true, credit: true, currency: true } } },
  })
  const out: InvariantViolation[] = []
  for (const e of entries) {
    const debit = sum(e.lines.map((l) => l.debit))
    const credit = sum(e.lines.map((l) => l.credit))
    if (e.lines.length < 2) out.push({ code: 'JOURNAL_TOO_FEW_LINES', ref: e.id, message: `Entry ${e.idempotencyKey} has ${e.lines.length} line(s).` })
    if (!debit.equals(credit)) {
      out.push({ code: 'JOURNAL_UNBALANCED', ref: e.id, message: `Entry ${e.idempotencyKey}: debits ${money(debit)} ≠ credits ${money(credit)}.` })
    }
    if (e.lines.some((l) => l.debit.lt(0) || l.credit.lt(0) || (l.debit.gt(0) && l.credit.gt(0)) || (l.debit.isZero() && l.credit.isZero()))) {
      out.push({ code: 'JOURNAL_LINE_NOT_ONE_SIDED', ref: e.id, message: `Entry ${e.idempotencyKey} has a line that is negative, two-sided or empty.` })
    }
    if (new Set(e.lines.map((l) => l.currency)).size > 1) {
      out.push({ code: 'JOURNAL_MULTI_CURRENCY', ref: e.id, message: `Entry ${e.idempotencyKey} mixes currencies.` })
    }
  }
  return out
}

/** A reversal is the exact inverse of its original, and nothing reverses a reversal. */
export const checkJournalReversals: Check = async (db, scope) => {
  const ids = await scopedJournalEntryIds(db, scope)
  const reversals = await db.journalEntry.findMany({
    where: { reversalOfId: { not: null }, ...(ids ? { OR: [{ id: { in: ids } }, { reversalOfId: { in: ids } }] } : {}) },
    select: {
      id: true,
      idempotencyKey: true,
      lines: true,
      reversalOf: { select: { id: true, idempotencyKey: true, reversalOfId: true, lines: true } },
    },
  })
  const out: InvariantViolation[] = []
  const key = (l: { accountType: string; memberId: string | null; accountRefType: string | null; accountRefId: string | null }) =>
    `${l.accountType}|${l.memberId ?? ''}|${l.accountRefType ?? ''}|${l.accountRefId ?? ''}`
  for (const r of reversals) {
    const original = r.reversalOf!
    if (original.reversalOfId) {
      out.push({ code: 'JOURNAL_REVERSAL_OF_REVERSAL', ref: r.id, message: `Entry ${r.idempotencyKey} reverses a reversal (${original.idempotencyKey}).` })
    }
    const net = new Map<string, D>()
    for (const l of original.lines) net.set(key(l), (net.get(key(l)) ?? ZERO).plus(l.debit).minus(l.credit))
    for (const l of r.lines) net.set(key(l), (net.get(key(l)) ?? ZERO).plus(l.debit).minus(l.credit))
    if ([...net.values()].some((v) => !v.isZero())) {
      out.push({ code: 'JOURNAL_REVERSAL_NOT_INVERSE', ref: r.id, message: `Entry ${r.idempotencyKey} is not the exact inverse of ${original.idempotencyKey}.` })
    }
  }
  return out
}

/**
 * Every payment has exactly one (original) journal entry, its debits equal the payment total, its
 * allocations add up to the total, and the entry is reversed exactly when the payment is.
 */
export const checkPayments: Check = async (db, scope) => {
  const payments = await db.payment.findMany({
    where: { memberId: memberFilter(scope) },
    select: {
      id: true,
      paymentNumber: true,
      status: true,
      totalConfirmedAmount: true,
      allocations: { select: { amount: true, status: true, journalEntryId: true } },
    },
  })
  if (payments.length === 0) return []
  const paymentIds = payments.map((p) => p.id)
  const [bySource, fundings] = await Promise.all([
    db.journalEntry.findMany({
      where: { sourceId: { in: paymentIds }, sourceType: { in: ['PAYMENT', 'WALLET_APPLICATION'] }, reversalOfId: null },
      select: { id: true, sourceId: true },
    }),
    db.recoveryFunding.findMany({ where: { paymentId: { in: paymentIds } }, select: { paymentId: true, journalEntryId: true } }),
  ])
  const entryIdsByPayment = new Map<string, Set<string>>()
  const add = (pid: string, eid: string | null) => {
    if (!eid) return
    if (!entryIdsByPayment.has(pid)) entryIdsByPayment.set(pid, new Set())
    entryIdsByPayment.get(pid)!.add(eid)
  }
  for (const e of bySource) add(e.sourceId, e.id)
  for (const f of fundings) add(f.paymentId!, f.journalEntryId)
  for (const p of payments) for (const a of p.allocations) add(p.id, a.journalEntryId)

  const allEntryIds = [...new Set([...entryIdsByPayment.values()].flatMap((s) => [...s]))]
  const entries = await db.journalEntry.findMany({
    where: { id: { in: allEntryIds } },
    select: { id: true, reversalOfId: true, reversedBy: { select: { id: true } }, lines: { select: { debit: true } } },
  })
  const entryById = new Map(entries.map((e) => [e.id, e]))

  const out: InvariantViolation[] = []
  for (const p of payments) {
    const originals = [...(entryIdsByPayment.get(p.id) ?? [])].map((id) => entryById.get(id)).filter((e) => e && !e.reversalOfId)
    if (originals.length !== 1) {
      out.push({ code: 'PAYMENT_JOURNAL_COUNT', ref: p.id, message: `Payment ${p.paymentNumber} has ${originals.length} journal entries (expected 1).` })
      continue
    }
    const entry = originals[0]!
    const debits = sum(entry.lines.map((l) => l.debit))
    if (!debits.equals(p.totalConfirmedAmount)) {
      out.push({ code: 'PAYMENT_JOURNAL_TOTAL', ref: p.id, message: `Payment ${p.paymentNumber}: journal ${money(debits)} ≠ payment ${money(p.totalConfirmedAmount)}.` })
    }
    const allocated = sum(p.allocations.map((a) => a.amount))
    if (p.allocations.length > 0 && !allocated.equals(p.totalConfirmedAmount)) {
      out.push({ code: 'PAYMENT_ALLOCATION_TOTAL', ref: p.id, message: `Payment ${p.paymentNumber}: allocations ${money(allocated)} ≠ payment ${money(p.totalConfirmedAmount)}.` })
    }
    const reversed = p.status === PaymentStatus.REVERSED
    if (reversed && p.allocations.some((a) => a.status === AllocationStatus.ACTIVE)) {
      out.push({ code: 'REVERSED_PAYMENT_ACTIVE_ALLOCATION', ref: p.id, message: `Reversed payment ${p.paymentNumber} still has ACTIVE allocations.` })
    }
    if (!reversed && p.allocations.some((a) => a.status !== AllocationStatus.ACTIVE)) {
      out.push({ code: 'CONFIRMED_PAYMENT_REVERSED_ALLOCATION', ref: p.id, message: `Confirmed payment ${p.paymentNumber} has reversed allocations.` })
    }
    if (reversed !== Boolean(entry.reversedBy)) {
      out.push({
        code: 'PAYMENT_REVERSAL_JOURNAL',
        ref: p.id,
        message: `Payment ${p.paymentNumber} is ${p.status} but its journal entry is ${entry.reversedBy ? '' : 'not '}reversed.`,
      })
    }
  }
  return out
}

/** Lines on member sub-ledgers always name the member. */
export const checkMemberLinesHaveOwner: Check = async (db, scope) => {
  if (!isGlobal(scope)) return []
  const memberAccounts = [
    LedgerAccountType.MEMBER_WALLET_LIABILITY,
    LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY,
    LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL,
    LedgerAccountType.LOAN_INTEREST_RECEIVABLE,
    LedgerAccountType.LOAN_PENALTY_RECEIVABLE,
    LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY,
    LedgerAccountType.EAJO_ADVANCE_RECEIVABLE,
    LedgerAccountType.EAJO_PENALTY_RECEIVABLE,
    LedgerAccountType.REVERSAL_SHORTFALL_RECEIVABLE,
    LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE,
  ]
  const n = await db.journalLine.count({ where: { accountType: { in: memberAccounts }, memberId: null } })
  return n > 0 ? [{ code: 'MEMBER_LINE_WITHOUT_OWNER', message: `${n} member sub-ledger line(s) have no member.` }] : []
}

// ---------------------------------------------------------------------------------------------
// Wallet and member balances
// ---------------------------------------------------------------------------------------------

async function balancesBy(
  db: Db,
  accountType: LedgerAccountType,
  by: 'memberId' | 'accountRefId',
  where: Prisma.JournalLineWhereInput,
): Promise<Map<string, { debit: D; credit: D }>> {
  const rows = await db.journalLine.groupBy({
    by: [by],
    where: { accountType, ...where },
    _sum: { debit: true, credit: true },
  })
  const map = new Map<string, { debit: D; credit: D }>()
  for (const r of rows) {
    const k = (r as Record<string, unknown>)[by] as string | null
    if (k) map.set(k, { debit: r._sum.debit ?? ZERO, credit: r._sum.credit ?? ZERO })
  }
  return map
}

/** Wallet = Σ wallet journal lines ≥ 0, and available (wallet − open withdrawal holds) ≥ 0. */
export const checkWallets: Check = async (db, scope) => {
  const wallets = await balancesBy(db, LedgerAccountType.MEMBER_WALLET_LIABILITY, 'memberId', { memberId: memberFilter(scope) })
  const holds = await db.walletWithdrawal.groupBy({
    by: ['memberId'],
    where: { memberId: memberFilter(scope), status: { in: ['REQUESTED', 'APPROVED'] } },
    _sum: { amount: true },
  })
  const holdBy = new Map(holds.map((h) => [h.memberId, h._sum.amount ?? ZERO]))
  const out: InvariantViolation[] = []
  for (const memberId of new Set([...wallets.keys(), ...holdBy.keys()])) {
    const w = wallets.get(memberId)
    const total = w ? w.credit.minus(w.debit) : ZERO
    const available = total.minus(holdBy.get(memberId) ?? ZERO)
    if (total.lt(0)) out.push({ code: 'WALLET_NEGATIVE', ref: memberId, message: `Wallet of ${memberId} is ${money(total)}.` })
    if (available.lt(0)) {
      out.push({ code: 'WALLET_AVAILABLE_NEGATIVE', ref: memberId, message: `Available wallet of ${memberId} is ${money(available)}.` })
    }
  }
  const shortfall = await balancesBy(db, LedgerAccountType.REVERSAL_SHORTFALL_RECEIVABLE, 'memberId', { memberId: memberFilter(scope) })
  for (const [memberId, b] of shortfall) {
    if (b.debit.minus(b.credit).lt(0)) {
      out.push({ code: 'SHORTFALL_RECEIVABLE_NEGATIVE', ref: memberId, message: `Reversal shortfall receivable of ${memberId} is negative.` })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Savings
// ---------------------------------------------------------------------------------------------

const SAVINGS_HOLDING_STATUSES: SavingsStatus[] = [
  SavingsStatus.PENDING,
  SavingsStatus.ACTIVE,
  SavingsStatus.MATURED,
  SavingsStatus.WITHDRAWAL_PENDING,
]

export const checkSavings: Check = async (db, scope) => {
  const plans = await db.savings.findMany({
    where: { userId: memberFilter(scope) },
    select: {
      id: true,
      userId: true,
      status: true,
      withdrawalKind: true,
      currentBalance: true,
      totalDeposited: true,
      ratePercentSnapshot: true,
      startDate: true,
      maturityDate: true,
      lots: {
        select: {
          id: true,
          principal: true,
          valueDate: true,
          interestBearing: true,
          forfeitedAt: true,
          voidedAt: true,
          savingsPeriodId: true,
          allocation: { select: { status: true, amount: true } },
          accruals: { where: { reversedAt: null }, select: { amount: true, accrualDate: true, postingSeq: true } },
        },
      },
      periods: { select: { id: true, periodNumber: true, amountPaid: true, amountDue: true } },
    },
  })
  if (plans.length === 0) return []
  const planIds = plans.map((p) => p.id)
  const [ledger, fundings, allocations] = await Promise.all([
    balancesBy(db, LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY, 'accountRefId', { accountRefId: { in: planIds } }),
    db.recoveryFunding.groupBy({ by: ['savingsId'], where: { savingsId: { in: planIds }, reversedAt: null }, _sum: { amount: true } }),
    db.paymentAllocation.findMany({
      where: { targetType: AllocationTargetType.SAVINGS, targetId: { in: planIds }, status: AllocationStatus.ACTIVE },
      select: { id: true, targetId: true, periodId: true, amount: true, componentType: true, savingsLot: { select: { id: true, voidedAt: true } } },
    }),
  ])
  const recovered = new Map(fundings.map((f) => [f.savingsId!, f._sum.amount ?? ZERO]))

  const out: InvariantViolation[] = []
  for (const p of plans) {
    if (p.currentBalance.lt(0) || p.totalDeposited.lt(0)) {
      out.push({ code: 'SAVINGS_NEGATIVE', ref: p.id, message: `Plan ${p.id} has a negative balance (${money(p.currentBalance)}).` })
    }
    const l = ledger.get(p.id)
    const ledgerBalance = l ? l.credit.minus(l.debit) : ZERO
    if (!ledgerBalance.equals(p.currentBalance)) {
      out.push({
        code: 'SAVINGS_LEDGER_MISMATCH',
        ref: p.id,
        message: `Plan ${p.id}: balance ${money(p.currentBalance)} ≠ principal liability ${money(ledgerBalance)}.`,
      })
    }
    const liveLots = p.lots.filter((lot) => !lot.voidedAt)
    if (SAVINGS_HOLDING_STATUSES.includes(p.status)) {
      const expected = sum(liveLots.map((lot) => lot.principal)).minus(recovered.get(p.id) ?? ZERO)
      if (!expected.equals(p.currentBalance)) {
        out.push({
          code: 'SAVINGS_LOTS_MISMATCH',
          ref: p.id,
          message: `Plan ${p.id}: balance ${money(p.currentBalance)} ≠ un-voided lots − recovered principal ${money(expected)}.`,
        })
      }
    } else if (!p.currentBalance.isZero()) {
      out.push({ code: 'SAVINGS_CLOSED_WITH_BALANCE', ref: p.id, message: `Plan ${p.id} is ${p.status} but holds ${money(p.currentBalance)}.` })
    }

    // Lots ↔ allocations: every ACTIVE savings principal allocation has one live lot, and back.
    for (const lot of p.lots) {
      const allocationActive = lot.allocation.status === AllocationStatus.ACTIVE
      if (allocationActive === Boolean(lot.voidedAt)) {
        out.push({ code: 'SAVINGS_LOT_ALLOCATION_MISMATCH', ref: lot.id, message: `Lot ${lot.id} is ${lot.voidedAt ? 'voided' : 'live'} but its allocation is ${lot.allocation.status}.` })
      }
      if (!lot.principal.equals(lot.allocation.amount)) {
        out.push({ code: 'SAVINGS_LOT_ALLOCATION_MISMATCH', ref: lot.id, message: `Lot ${lot.id} principal differs from its allocation.` })
      }
      const posted = sum(lot.accruals.map((a) => a.amount))
      if ((lot.voidedAt || lot.forfeitedAt || !lot.interestBearing) && posted.gt(0)) {
        out.push({ code: 'SAVINGS_ACCRUAL_ON_DEAD_LOT', ref: lot.id, message: `Lot ${lot.id} is voided/forfeited but carries ${money(posted)} of active interest.` })
      }
      const dates = lot.accruals.map((a) => a.accrualDate.toISOString())
      if (new Set(dates).size !== dates.length) {
        out.push({ code: 'SAVINGS_ACCRUAL_DUPLICATE', ref: lot.id, message: `Lot ${lot.id} has two active accruals on one date.` })
      }
      if (p.startDate && p.maturityDate) {
        const full = roundMoney(
          lotInterest({
            principal: lot.principal,
            ratePercent: p.ratePercentSnapshot,
            lotValueDate: lot.valueDate,
            planStartDate: p.startDate,
            maturityDate: p.maturityDate,
          }),
        )
        if (posted.gt(full)) {
          out.push({ code: 'SAVINGS_ACCRUAL_EXCEEDS_LOT_INTEREST', ref: lot.id, message: `Lot ${lot.id}: posted ${money(posted)} > lotInterest ${money(full)}.` })
        }
        const maturedHeld =
          p.status === SavingsStatus.MATURED ||
          ((p.status === SavingsStatus.WITHDRAWAL_PENDING || p.status === SavingsStatus.WITHDRAWN) &&
            p.withdrawalKind === SavingsWithdrawalKind.MATURITY)
        if (maturedHeld && !lot.voidedAt && !lot.forfeitedAt && lot.interestBearing && !posted.equals(full)) {
          out.push({ code: 'SAVINGS_ACCRUAL_INCOMPLETE_AT_MATURITY', ref: lot.id, message: `Lot ${lot.id}: posted ${money(posted)} ≠ lotInterest ${money(full)} at maturity.` })
        }
      }
    }
    const lotAllocations = allocations.filter((a) => a.targetId === p.id && a.componentType === PaymentComponentType.PRINCIPAL)
    for (const a of lotAllocations) {
      if (!a.savingsLot || a.savingsLot.voidedAt) {
        out.push({ code: 'SAVINGS_LOT_ALLOCATION_MISMATCH', ref: a.id, message: `Active savings allocation ${a.id} has no live lot.` })
      }
    }
    // Regular-plan periods: paid = Σ ACTIVE allocations to the period.
    for (const period of p.periods) {
      const paid = sum(allocations.filter((a) => a.periodId === period.id).map((a) => a.amount))
      if (!paid.equals(period.amountPaid)) {
        out.push({
          code: 'SAVINGS_PERIOD_PAID_MISMATCH',
          ref: period.id,
          message: `Plan ${p.id} period ${period.periodNumber}: amountPaid ${money(period.amountPaid)} ≠ active allocations ${money(paid)}.`,
        })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------------------------

type ComponentSums = { principal: D; interest: D; penalty: D; contribution: D }

async function activeAllocationsByPeriod(db: Db, targetType: AllocationTargetType, targetIds: string[]) {
  const rows = await db.paymentAllocation.groupBy({
    by: ['periodId', 'componentType'],
    where: { targetType, targetId: { in: targetIds }, status: AllocationStatus.ACTIVE, periodId: { not: null } },
    _sum: { amount: true },
  })
  const map = new Map<string, ComponentSums>()
  for (const r of rows) {
    const k = r.periodId!
    const s = map.get(k) ?? { principal: ZERO, interest: ZERO, penalty: ZERO, contribution: ZERO }
    const v = r._sum.amount ?? ZERO
    if (r.componentType === PaymentComponentType.PRINCIPAL) s.principal = s.principal.plus(v)
    else if (r.componentType === PaymentComponentType.INTEREST) s.interest = s.interest.plus(v)
    else if (r.componentType === PaymentComponentType.PENALTY) s.penalty = s.penalty.plus(v)
    else if (r.componentType === PaymentComponentType.CONTRIBUTION) s.contribution = s.contribution.plus(v)
    map.set(k, s)
  }
  return map
}

const NO_SUMS: ComponentSums = { principal: ZERO, interest: ZERO, penalty: ZERO, contribution: ZERO }

export const checkLoans: Check = async (db, scope) => {
  const loans = await db.loan.findMany({
    where: { userId: memberFilter(scope) },
    select: {
      id: true,
      status: true,
      approvedAmount: true,
      requestedAmount: true,
      penaltyCapType: true,
      penaltyCapValue: true,
      disbursementId: true,
      instalments: {
        select: {
          id: true,
          instalmentNumber: true,
          principalDue: true,
          interestDue: true,
          principalPaid: true,
          interestPaid: true,
          penaltyAssessed: true,
          penaltyPaid: true,
          penaltyWaived: true,
          principalWrittenOff: true,
          interestWrittenOff: true,
          status: true,
          penalties: { where: { reversedAt: null }, select: { amount: true } },
        },
      },
    },
  })
  if (loans.length === 0) return []
  const loanIds = loans.map((l) => l.id)
  const [byPeriod, receivable, penaltyReceivable] = await Promise.all([
    activeAllocationsByPeriod(db, AllocationTargetType.LOAN, loanIds),
    balancesBy(db, LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL, 'accountRefId', { accountRefId: { in: loanIds } }),
    balancesBy(db, LedgerAccountType.LOAN_PENALTY_RECEIVABLE, 'accountRefId', { accountRefId: { in: loanIds } }),
  ])
  const out: InvariantViolation[] = []
  for (const loan of loans) {
    let assessedTotal = ZERO
    let owedPrincipal = ZERO
    let owedPenalty = ZERO
    let allSettled = loan.instalments.length > 0
    for (const i of loan.instalments) {
      const ref = `${loan.id}#${i.instalmentNumber}`
      const alloc = byPeriod.get(i.id) ?? NO_SUMS
      if (!alloc.principal.equals(i.principalPaid) || !alloc.interest.equals(i.interestPaid) || !alloc.penalty.equals(i.penaltyPaid)) {
        out.push({
          code: 'LOAN_ALLOCATION_MISMATCH',
          ref,
          message: `Loan ${ref}: paid P/I/Pen ${money(i.principalPaid)}/${money(i.interestPaid)}/${money(i.penaltyPaid)} ≠ active allocations ${money(alloc.principal)}/${money(alloc.interest)}/${money(alloc.penalty)}.`,
        })
      }
      if (
        i.principalPaid.plus(i.principalWrittenOff).gt(i.principalDue) ||
        i.interestPaid.plus(i.interestWrittenOff).gt(i.interestDue) ||
        i.penaltyPaid.plus(i.penaltyWaived).gt(i.penaltyAssessed)
      ) {
        out.push({ code: 'LOAN_INSTALMENT_OVERPAID', ref, message: `Loan ${ref} is paid/written off beyond what is due.` })
      }
      if ([i.principalPaid, i.interestPaid, i.penaltyAssessed, i.penaltyPaid, i.penaltyWaived, i.principalWrittenOff, i.interestWrittenOff].some((v) => v.lt(0))) {
        out.push({ code: 'LOAN_INSTALMENT_NEGATIVE', ref, message: `Loan ${ref} has a negative amount.` })
      }
      const accrued = sum(i.penalties.map((p) => p.amount))
      if (!accrued.equals(i.penaltyAssessed)) {
        out.push({ code: 'LOAN_PENALTY_ACCRUAL_MISMATCH', ref, message: `Loan ${ref}: penaltyAssessed ${money(i.penaltyAssessed)} ≠ active accruals ${money(accrued)}.` })
      }
      assessedTotal = assessedTotal.plus(i.penaltyAssessed)
      owedPenalty = owedPenalty.plus(i.penaltyAssessed.minus(i.penaltyPaid).minus(i.penaltyWaived))
      owedPrincipal = owedPrincipal.plus(i.principalDue.minus(i.principalPaid).minus(i.principalWrittenOff))
      const settled =
        i.principalPaid.plus(i.principalWrittenOff).gte(i.principalDue) &&
        i.interestPaid.plus(i.interestWrittenOff).gte(i.interestDue) &&
        i.penaltyPaid.plus(i.penaltyWaived).gte(i.penaltyAssessed)
      if (!settled) allSettled = false
      if (i.status === PaymentPeriodStatus.COMPLETED && !settled) {
        out.push({ code: 'LOAN_STATUS_MISMATCH', ref, message: `Loan ${ref} is COMPLETED but still owes money.` })
      }
    }
    const capBase = loan.approvedAmount ?? loan.requestedAmount
    const cap = calculatePenaltyCap(capBase, loan.penaltyCapType ?? PenaltyCapType.PERCENT_OF_PRINCIPAL, loan.penaltyCapValue ?? 100)
    if (assessedTotal.gt(cap)) {
      out.push({ code: 'LOAN_PENALTY_CAP_EXCEEDED', ref: loan.id, message: `Loan ${loan.id}: penalties ${money(assessedTotal)} > cap ${money(cap)}.` })
    }
    const pr = penaltyReceivable.get(loan.id)
    const ledgerPenalty = pr ? pr.debit.minus(pr.credit) : ZERO
    if (!ledgerPenalty.equals(owedPenalty)) {
      out.push({
        code: 'LOAN_PENALTY_RECEIVABLE_MISMATCH',
        ref: loan.id,
        message: `Loan ${loan.id}: penalty receivable ${money(ledgerPenalty)} ≠ assessed − paid − waived ${money(owedPenalty)}.`,
      })
    }
    if (loan.status === LoanStatus.COMPLETED && !allSettled) {
      out.push({ code: 'LOAN_STATUS_MISMATCH', ref: loan.id, message: `Loan ${loan.id} is COMPLETED with unsettled instalments.` })
    }
    if ((loan.status === LoanStatus.ACTIVE || loan.status === LoanStatus.OVERDUE) && allSettled) {
      out.push({ code: 'LOAN_STATUS_MISMATCH', ref: loan.id, message: `Loan ${loan.id} is ${loan.status} but every instalment is settled.` })
    }
    if (loan.disbursementId && loan.instalments.length > 0) {
      const scheduled = sum(loan.instalments.map((i) => i.principalDue))
      if (loan.approvedAmount && !scheduled.equals(loan.approvedAmount)) {
        out.push({ code: 'LOAN_SCHEDULE_PRINCIPAL', ref: loan.id, message: `Loan ${loan.id}: scheduled principal ${money(scheduled)} ≠ approved ${money(loan.approvedAmount)}.` })
      }
      const r = receivable.get(loan.id)
      const ledgerPrincipal = r ? r.debit.minus(r.credit) : ZERO
      if (!ledgerPrincipal.equals(owedPrincipal)) {
        out.push({
          code: 'LOAN_RECEIVABLE_MISMATCH',
          ref: loan.id,
          message: `Loan ${loan.id}: receivable principal ${money(ledgerPrincipal)} ≠ approved − principal paid − written off ${money(owedPrincipal)}.`,
        })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// E-ajo
// ---------------------------------------------------------------------------------------------

export const checkEAjo: Check = async (db, scope) => {
  const participants = await db.eAjoMember.findMany({
    where: { userId: memberFilter(scope) },
    select: {
      id: true,
      status: true,
      payoutPosition: true,
      earlySlotPenaltyPercent: true,
      penaltyCapType: true,
      penaltyCapValue: true,
      group: { select: { contributionAmount: true, totalSlots: true, penaltyCapType: true, penaltyCapValue: true } },
      payout: true,
      contributionPeriods: {
        select: {
          id: true,
          periodNumber: true,
          contributionDue: true,
          contributionPaid: true,
          contributionWrittenOff: true,
          penaltyAssessed: true,
          penaltyPaid: true,
          penaltyWaived: true,
          status: true,
          penalties: { where: { reversedAt: null }, select: { amount: true } },
        },
      },
    },
  })
  if (participants.length === 0) return []
  const participantIds = participants.map((p) => p.id)
  const [byPeriod, liability, advance, penaltyReceivable] = await Promise.all([
    activeAllocationsByPeriod(db, AllocationTargetType.EAJO, participantIds),
    balancesBy(db, LedgerAccountType.EAJO_CONTRIBUTION_LIABILITY, 'accountRefId', { accountRefId: { in: participantIds } }),
    balancesBy(db, LedgerAccountType.EAJO_ADVANCE_RECEIVABLE, 'accountRefId', { accountRefId: { in: participantIds } }),
    balancesBy(db, LedgerAccountType.EAJO_PENALTY_RECEIVABLE, 'accountRefId', { accountRefId: { in: participantIds } }),
  ])
  const out: InvariantViolation[] = []
  for (const m of participants) {
    let assessedTotal = ZERO
    let owedPenalty = ZERO
    let contributed = ZERO
    for (const period of m.contributionPeriods) {
      const ref = `${m.id}#${period.periodNumber}`
      const alloc = byPeriod.get(period.id) ?? NO_SUMS
      if (!alloc.contribution.equals(period.contributionPaid) || !alloc.penalty.equals(period.penaltyPaid)) {
        out.push({
          code: 'EAJO_ALLOCATION_MISMATCH',
          ref,
          message: `E-ajo ${ref}: paid ${money(period.contributionPaid)}/${money(period.penaltyPaid)} ≠ active allocations ${money(alloc.contribution)}/${money(alloc.penalty)}.`,
        })
      }
      if (
        period.contributionPaid.plus(period.contributionWrittenOff).gt(period.contributionDue) ||
        period.penaltyPaid.plus(period.penaltyWaived).gt(period.penaltyAssessed)
      ) {
        out.push({ code: 'EAJO_PERIOD_OVERPAID', ref, message: `E-ajo ${ref} is paid/written off beyond what is due.` })
      }
      const accrued = sum(period.penalties.map((p) => p.amount))
      if (!accrued.equals(period.penaltyAssessed)) {
        out.push({ code: 'EAJO_PENALTY_ACCRUAL_MISMATCH', ref, message: `E-ajo ${ref}: penaltyAssessed ${money(period.penaltyAssessed)} ≠ active accruals ${money(accrued)}.` })
      }
      const settled =
        period.contributionPaid.plus(period.contributionWrittenOff).gte(period.contributionDue) &&
        period.penaltyPaid.plus(period.penaltyWaived).gte(period.penaltyAssessed)
      if (period.status === PaymentPeriodStatus.COMPLETED && !settled) {
        out.push({ code: 'EAJO_STATUS_MISMATCH', ref, message: `E-ajo ${ref} is COMPLETED but still owes money.` })
      }
      assessedTotal = assessedTotal.plus(period.penaltyAssessed)
      owedPenalty = owedPenalty.plus(period.penaltyAssessed.minus(period.penaltyPaid).minus(period.penaltyWaived))
      contributed = contributed.plus(period.contributionPaid).plus(period.contributionWrittenOff)
    }
    const pr = penaltyReceivable.get(m.id)
    const ledgerPenalty = pr ? pr.debit.minus(pr.credit) : ZERO
    if (!ledgerPenalty.equals(owedPenalty)) {
      out.push({ code: 'EAJO_PENALTY_RECEIVABLE_MISMATCH', ref: m.id, message: `E-ajo participant ${m.id}: penalty receivable ${money(ledgerPenalty)} ≠ assessed − paid − waived ${money(owedPenalty)}.` })
    }
    // Contributions sit in the liability before the payout and reduce the advance after it. The
    // payout debits the liability by what it held and the advance by c×N − held, so:
    // liability − advance = contributions − (PAID ? c×N : 0).
    if (m.status !== 'CANCELLED') {
      const l = liability.get(m.id)
      const a = advance.get(m.id)
      const net = (l ? l.credit.minus(l.debit) : ZERO).minus(a ? a.debit.minus(a.credit) : ZERO)
      const paidOut = m.payout?.status === 'PAID' ? m.payout.expectedPayout : ZERO
      if (!net.equals(contributed.minus(paidOut))) {
        out.push({
          code: 'EAJO_CONTRIBUTION_LEDGER_MISMATCH',
          ref: m.id,
          message: `E-ajo participant ${m.id}: liability − advance ${money(net)} ≠ contributions − paid out ${money(contributed.minus(paidOut))}.`,
        })
      }
    }
    const c = m.group.contributionAmount
    const N = m.group.totalSlots
    const capType = m.penaltyCapType ?? m.group.penaltyCapType ?? PenaltyCapType.PERCENT_OF_PRINCIPAL
    const capValue = m.penaltyCapValue ?? m.group.penaltyCapValue ?? 100
    const cap = calculatePenaltyCap(roundMoney(c.mul(N)), capType, capValue)
    if (assessedTotal.gt(cap)) {
      out.push({ code: 'EAJO_PENALTY_CAP_EXCEEDED', ref: m.id, message: `E-ajo participant ${m.id}: penalties ${money(assessedTotal)} > cap ${money(cap)}.` })
    }
    if (m.payout) {
      const expected = calculateEAjoPayout({
        monthlyContribution: c,
        totalSlots: N,
        slotNumber: m.payoutPosition,
        earlySlotPenaltyPercent: m.payout.earlySlotPenaltyPercent,
      })
      if (
        !m.payout.expectedPayout.equals(expected.expectedPayout) ||
        !m.payout.advanceAmount.equals(expected.advanceAmount) ||
        !m.payout.earlySlotPenalty.equals(expected.earlySlotPenalty) ||
        !m.payout.netPayout.equals(expected.netPayout) ||
        !m.payout.netPayout.equals(m.payout.expectedPayout.minus(m.payout.earlySlotPenalty))
      ) {
        out.push({
          code: 'EAJO_PAYOUT_FORMULA',
          ref: m.id,
          message: `E-ajo participant ${m.id}: payout ${money(m.payout.netPayout)} / advance ${money(m.payout.advanceAmount)} do not follow c×N − penalty / c×(N−s).`,
        })
      }
      if (m.payout.status === 'ELIGIBLE') {
        const payoutPeriod = m.contributionPeriods.find((p) => p.periodNumber === m.payoutPosition)
        if (!payoutPeriod || payoutPeriod.contributionPaid.plus(payoutPeriod.contributionWrittenOff).lt(payoutPeriod.contributionDue)) {
          out.push({ code: 'EAJO_PAYOUT_ELIGIBLE_UNPAID', ref: m.id, message: `E-ajo participant ${m.id} is ELIGIBLE but the payout-month contribution is not settled.` })
        }
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Guarantees and the own-savings lien
// ---------------------------------------------------------------------------------------------

const HOLDING_GUARANTEE_STATES: GuaranteeState[] = [GuaranteeState.PENDING, GuaranteeState.CONSENTED, GuaranteeState.AWAITING_RECONSENT]

export const checkGuarantees: Check = async (db, scope) => {
  const reservations = await db.guaranteeReservation.findMany({
    where: scope.memberIds ? { OR: [{ guarantorId: { in: scope.memberIds } }, { applicantId: { in: scope.memberIds } }] } : undefined,
    select: { id: true, guarantorId: true, state: true, requestedAmount: true, consentedAmount: true, reservedAmount: true },
  })
  const out: InvariantViolation[] = []
  const held = new Map<string, D>()
  for (const r of reservations) {
    if (r.reservedAmount.lt(0) || r.consentedAmount.lt(0)) {
      out.push({ code: 'GUARANTEE_NEGATIVE', ref: r.id, message: `Reservation ${r.id} has a negative amount.` })
    }
    if (r.state !== GuaranteeState.PENDING && r.reservedAmount.gt(r.consentedAmount)) {
      out.push({ code: 'GUARANTEE_ABOVE_CONSENT', ref: r.id, message: `Reservation ${r.id}: reserved ${money(r.reservedAmount)} > consented ${money(r.consentedAmount)}.` })
    }
    if (!HOLDING_GUARANTEE_STATES.includes(r.state)) {
      if (!r.reservedAmount.isZero()) {
        out.push({ code: 'GUARANTEE_CLOSED_STILL_HOLDS', ref: r.id, message: `Reservation ${r.id} is ${r.state} but still reserves ${money(r.reservedAmount)}.` })
      }
      continue
    }
    const amount = r.state === GuaranteeState.PENDING ? r.requestedAmount : r.reservedAmount
    held.set(r.guarantorId, (held.get(r.guarantorId) ?? ZERO).plus(amount))
  }
  const guarantorIds = [...held.keys()].filter((id) => !scope.memberIds || scope.memberIds.includes(id))
  if (guarantorIds.length > 0) {
    const [savings, alerts] = await Promise.all([
      db.savings.groupBy({
        by: ['userId'],
        where: { userId: { in: guarantorIds }, status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED] } },
        _sum: { currentBalance: true },
      }),
      db.capacityBreachAlert.findMany({
        where: { memberId: { in: guarantorIds }, status: StaffTaskStatus.OPEN },
        select: { memberId: true },
      }),
    ])
    const eligible = new Map(savings.map((s) => [s.userId, s._sum.currentBalance ?? ZERO]))
    const alerted = new Set(alerts.map((a) => a.memberId))
    for (const g of guarantorIds) {
      const e = eligible.get(g) ?? ZERO
      if (held.get(g)!.gt(e) && !alerted.has(g)) {
        out.push({
          code: 'GUARANTEE_OVER_CAPACITY',
          ref: g,
          message: `Guarantor ${g} holds ${money(held.get(g)!)} of reservations against ${money(e)} of eligible savings, with no open capacity alert.`,
        })
      }
    }
  }

  // D-02 / A-04: no member-initiated savings withdrawal was requested while a loan held the lien.
  const lienLoans = await db.loan.findMany({
    where: { userId: memberFilter(scope), status: { in: [...ACTIVE_LOAN_LIEN_STATUSES] }, approvedAt: { not: null } },
    select: { id: true, userId: true, approvedAt: true },
  })
  if (lienLoans.length > 0) {
    const withdrawn = await db.savings.findMany({
      where: {
        userId: { in: [...new Set(lienLoans.map((l) => l.userId))] },
        withdrawalKind: { in: [SavingsWithdrawalKind.MATURITY, SavingsWithdrawalKind.EARLY] },
        withdrawalRequestedAt: { not: null },
        status: { in: [SavingsStatus.WITHDRAWAL_PENDING, SavingsStatus.WITHDRAWN] },
      },
      select: { id: true, userId: true, withdrawalRequestedAt: true },
    })
    for (const s of withdrawn) {
      const loan = lienLoans.find((l) => l.userId === s.userId && l.approvedAt! < s.withdrawalRequestedAt!)
      if (loan) {
        out.push({ code: 'SAVINGS_WITHDRAWN_UNDER_LIEN', ref: s.id, message: `Plan ${s.id} was withdrawn after loan ${loan.id} was approved and while it is still outstanding.` })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------------------------

/** No execution without a notice, a ready case after the deadline, and dual control (A-19). */
export const checkRecoveryExecutions: Check = async (db, scope) => {
  const cases = await db.recoveryCase.findMany({
    where: { borrowerId: memberFilter(scope), actions: { some: { type: RecoveryActionType.EXECUTED } } },
    select: {
      id: true,
      noticeIssuedAt: true,
      noticeDeadline: true,
      noticeIssuedById: true,
      actions: { orderBy: { createdAt: 'asc' }, select: { type: true, actorId: true, isSingleOperator: true, createdAt: true } },
    },
  })
  const out: InvariantViolation[] = []
  for (const c of cases) {
    if (!c.noticeIssuedAt || !c.noticeDeadline) {
      out.push({ code: 'RECOVERY_WITHOUT_NOTICE', ref: c.id, message: `Recovery case ${c.id} was executed without a final notice.` })
      continue
    }
    const firstExecution = c.actions.findIndex((a) => a.type === RecoveryActionType.EXECUTED)
    const readyBefore = c.actions.slice(0, firstExecution).some((a) => a.type === RecoveryActionType.MARKED_READY)
    const noticeBefore = c.actions.slice(0, firstExecution).some((a) => a.type === RecoveryActionType.NOTICE_ISSUED)
    if (!readyBefore || !noticeBefore) {
      out.push({ code: 'RECOVERY_BEFORE_NOTICE_PERIOD', ref: c.id, message: `Recovery case ${c.id} was executed before the notice period ended.` })
    }
    for (const a of c.actions) {
      if (a.type === RecoveryActionType.EXECUTED && a.actorId === c.noticeIssuedById && !a.isSingleOperator) {
        out.push({ code: 'RECOVERY_DUAL_CONTROL', ref: c.id, message: `Recovery case ${c.id} was executed by the notice issuer without the single-operator flag.` })
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Settlement (P3-11), suspense (P3-10) and bank postings (P3-10B)
// ---------------------------------------------------------------------------------------------

export const checkSettlements: Check = async (db, scope) => {
  const cases = await db.memberSettlementCase.findMany({
    where: { memberId: memberFilter(scope) },
    select: {
      id: true,
      caseNumber: true,
      memberId: true,
      status: true,
      eventDate: true,
      netAmount: true,
      payees: { select: { id: true, status: true, percentage: true, amount: true, disbursementId: true } },
    },
  })
  if (cases.length === 0) return []
  const payable = await balancesBy(db, LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, 'accountRefId', { accountRefId: { in: cases.map((c) => c.id) } })
  const out: InvariantViolation[] = []
  for (const c of cases) {
    const p = payable.get(c.id)
    const balance = p ? p.credit.minus(p.debit) : ZERO
    if (balance.lt(0)) out.push({ code: 'SETTLEMENT_PAYABLE_NEGATIVE', ref: c.id, message: `Case ${c.caseNumber}: payable ${money(balance)}.` })
    const paid = sum(c.payees.filter((x) => x.status === SettlementPayeeStatus.PAID).map((x) => x.amount))
    if (p && c.netAmount && !balance.equals(c.netAmount.minus(paid))) {
      out.push({ code: 'SETTLEMENT_PAYABLE_MISMATCH', ref: c.id, message: `Case ${c.caseNumber}: payable ${money(balance)} ≠ net − paid ${money(c.netAmount.minus(paid))}.` })
    }
    if (c.status === SettlementCaseStatus.PAYING || c.status === SettlementCaseStatus.CLOSED) {
      const shares = sum(c.payees.filter((x) => x.status !== SettlementPayeeStatus.REMOVED).map((x) => x.percentage))
      if (!shares.equals(100)) out.push({ code: 'SETTLEMENT_SHARES', ref: c.id, message: `Case ${c.caseNumber}: payee shares total ${shares.toFixed(2)}%.` })
    }
    if (c.status === SettlementCaseStatus.CLOSED) {
      const [wallet, activeSavings] = await Promise.all([
        balancesBy(db, LedgerAccountType.MEMBER_WALLET_LIABILITY, 'memberId', { memberId: c.memberId }),
        db.savings.count({ where: { userId: c.memberId, status: { in: SAVINGS_HOLDING_STATUSES } } }),
      ])
      const w = wallet.get(c.memberId)
      if (!balance.isZero() || (w && !w.credit.minus(w.debit).isZero()) || activeSavings > 0) {
        out.push({ code: 'SETTLEMENT_CLOSED_NOT_EMPTY', ref: c.id, message: `Closed case ${c.caseNumber} still has a payable, wallet or savings balance.` })
      }
    }
    for (const payee of c.payees.filter((x) => x.status === SettlementPayeeStatus.PAID)) {
      const n = await db.journalEntry.count({ where: { idempotencyKey: { startsWith: `settlement-payout:${payee.id}` }, reversalOfId: null } })
      if (n !== 1) out.push({ code: 'SETTLEMENT_PAYOUT_JOURNAL', ref: payee.id, message: `Paid payee ${payee.id} has ${n} payout entries.` })
    }
    if (c.status !== SettlementCaseStatus.CANCELLED) {
      const [loanPenalties, eajoPenalties] = await Promise.all([
        db.loanPenaltyAccrual.count({ where: { reversedAt: null, penaltyDate: { gte: c.eventDate }, instalment: { loan: { userId: c.memberId } } } }),
        db.eAjoPenaltyAccrual.count({ where: { reversedAt: null, penaltyDate: { gte: c.eventDate }, period: { eajoMember: { userId: c.memberId } } } }),
      ])
      if (loanPenalties + eajoPenalties > 0) {
        out.push({ code: 'SETTLEMENT_PENALTY_AFTER_EVENT', ref: c.id, message: `Case ${c.caseNumber}: penalties accrue on or after the event date.` })
      }
    }
  }
  return out
}

export const checkSuspense: Check = async (db, scope) => {
  if (!isGlobal(scope) && !scope.depositIds?.length) return []
  const deposits = await db.unidentifiedDeposit.findMany({
    where: scope.depositIds ? { id: { in: scope.depositIds } } : undefined,
    select: { id: true, depositNumber: true, amount: true, status: true, paymentId: true, refundJournalEntryId: true },
  })
  const out: InvariantViolation[] = []
  if (deposits.length === 0) return out
  const ledger = await balancesBy(db, LedgerAccountType.SUSPENSE_UNIDENTIFIED, 'accountRefId', { accountRefId: { in: deposits.map((d) => d.id) } })
  for (const d of deposits) {
    const l = ledger.get(d.id)
    const balance = l ? l.credit.minus(l.debit) : ZERO
    const expected = d.status === UnidentifiedDepositStatus.UNMATCHED ? d.amount : ZERO
    if (!balance.equals(expected)) {
      out.push({ code: 'SUSPENSE_MISMATCH', ref: d.id, message: `Deposit ${d.depositNumber} (${d.status}): suspense ${money(balance)} ≠ ${money(expected)}.` })
    }
    const entries = await db.journalEntry.count({ where: { idempotencyKey: `suspense-deposit:${d.id}` } })
    if (entries !== 1) out.push({ code: 'SUSPENSE_DEPOSIT_ENTRY', ref: d.id, message: `Deposit ${d.depositNumber} has ${entries} deposit entries.` })
    if (d.paymentId && d.refundJournalEntryId) {
      out.push({ code: 'SUSPENSE_TWO_EXITS', ref: d.id, message: `Deposit ${d.depositNumber} was both matched and refunded.` })
    }
  }
  return out
}

export const checkBankPostings: Check = async (db, scope) => {
  if (!isGlobal(scope) && !scope.bankPostingIds?.length) return []
  const postings = await db.bankStatementPosting.findMany({
    where: scope.bankPostingIds ? { id: { in: scope.bankPostingIds } } : undefined,
    select: { id: true, postingNumber: true, status: true, journalEntryId: true, reversalJournalEntryId: true },
  })
  const out: InvariantViolation[] = []
  for (const p of postings) {
    const posted = await db.journalEntry.findMany({
      where: { idempotencyKey: `bank-statement-posting:${p.id}` },
      select: { id: true, reversedBy: { select: { id: true } } },
    })
    const shouldHaveEntry = p.status === BankStatementPostingStatus.POSTED || p.status === BankStatementPostingStatus.REVERSED
    if (shouldHaveEntry ? posted.length !== 1 : posted.length !== 0) {
      out.push({ code: 'BANK_POSTING_ENTRY', ref: p.id, message: `Bank posting ${p.postingNumber} (${p.status}) has ${posted.length} entries.` })
    }
    const reversed = Boolean(posted[0]?.reversedBy)
    if (posted.length === 1 && reversed !== (p.status === BankStatementPostingStatus.REVERSED)) {
      out.push({ code: 'BANK_POSTING_REVERSAL', ref: p.id, message: `Bank posting ${p.postingNumber} is ${p.status} but its entry is ${reversed ? '' : 'not '}reversed.` })
    }
  }
  if (isGlobal(scope)) {
    const stray = await db.journalLine.count({
      where: {
        accountType: { in: [LedgerAccountType.BANK_CHARGES_EXPENSE, LedgerAccountType.BANK_INTEREST_INCOME] },
        NOT: { journalEntry: { OR: [{ idempotencyKey: { startsWith: 'bank-statement-posting:' } }, { idempotencyKey: { startsWith: 'bank-statement-posting-reversal:' } }] } },
      },
    })
    if (stray > 0) out.push({ code: 'BANK_POSTING_STRAY_LINES', message: `${stray} bank charge/interest line(s) come from other entries.` })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// People and records
// ---------------------------------------------------------------------------------------------

/** D-15: staff never hold member records or money; every schedule/value date column is a calendar date. */
export const checkStaffAndRecords: Check = async (db, scope) => {
  const staff = await db.user.findMany({
    where: { role: { in: [UserRole.OWNER, UserRole.ADMIN] }, id: memberFilter(scope) },
    select: {
      id: true,
      role: true,
      membership: { select: { id: true } },
      _count: { select: { savings: true, loans: true, eAjoMembers: true } },
    },
  })
  const out: InvariantViolation[] = []
  const staffIds = staff.map((s) => s.id)
  const staffWallets = staffIds.length
    ? await db.journalLine.groupBy({
        by: ['memberId'],
        where: { memberId: { in: staffIds }, accountType: { in: [LedgerAccountType.MEMBER_WALLET_LIABILITY, LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY] } },
        _count: { _all: true },
      })
    : []
  const withMoney = new Set(staffWallets.map((w) => w.memberId))
  for (const s of staff) {
    if (s.membership || s._count.savings || s._count.loans || s._count.eAjoMembers || withMoney.has(s.id)) {
      out.push({ code: 'STAFF_HAS_MEMBER_RECORDS', ref: s.id, message: `Staff user ${s.id} (${s.role}) has member records or member balances.` })
    }
  }
  if (isGlobal(scope)) {
    const dateColumns = await db.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND column_name IN ('dueDate', 'valueDate', 'effectiveDate', 'startDate', 'maturityDate', 'accrualDate', 'penaltyDate', 'eventDate')
        AND data_type <> 'date'`
    for (const c of dateColumns) {
      out.push({ code: 'DATE_COLUMN_NOT_CALENDAR', ref: `${c.table_name}.${c.column_name}`, message: `${c.table_name}.${c.column_name} is ${c.data_type}, not a calendar date.` })
    }
  }
  return out
}

export const FINANCIAL_INVARIANT_CHECKS: Record<string, Check> = {
  journalEntriesBalance: checkJournalEntriesBalance,
  journalReversals: checkJournalReversals,
  payments: checkPayments,
  memberLinesHaveOwner: checkMemberLinesHaveOwner,
  wallets: checkWallets,
  savings: checkSavings,
  loans: checkLoans,
  eajo: checkEAjo,
  guarantees: checkGuarantees,
  recoveryExecutions: checkRecoveryExecutions,
  settlements: checkSettlements,
  suspense: checkSuspense,
  bankPostings: checkBankPostings,
  staffAndRecords: checkStaffAndRecords,
}

/** Runs every check. With `memberIds`, only what belongs to those members. */
export async function checkFinancialInvariants(scope: InvariantScope = {}, db: Db = prisma): Promise<FinancialInvariantResult> {
  const violations: InvariantViolation[] = []
  for (const check of Object.values(FINANCIAL_INVARIANT_CHECKS)) {
    violations.push(...(await check(db, scope)))
  }
  return { passed: violations.length === 0, violations }
}
