/**
 * P5-01 loan invariants (guide P5-01, Rev 2): instalment paid amounts = ACTIVE allocations and
 * never above what is due; penalties assessed = un-reversed accruals ≤ the loan's cap; loan
 * receivable principal = approved principal − principal allocations; a backdated receipt and its
 * reversal move penalties correctly; completion releases the guarantee; replays change nothing;
 * no savings withdrawal while the loan holds the lien.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  AllocationTargetType,
  GuaranteeState,
  LedgerAccountType,
  LoanStatus,
  PaymentPeriodStatus,
} from '@/generated/prisma/enums'
import { calculatePenaltyCap } from '@/lib/domain/penalty-calculation'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { requestSavingsWithdrawal } from '@/lib/services/savings.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { checkGuarantees, checkLoans } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import {
  createDisbursedLoan,
  createMember,
  createSavingsProduct,
  createStaff,
  dayOffset,
  ensureOwner,
  newFixture,
  openFundedSavings,
  ownerActor,
  payReceipt,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'
import type { StaffActor } from '@/lib/authz/guards'

const fx = newFixture('loans')
let productId: string
let approver: StaffActor
let disburser: StaffActor

async function loanWithParties(tag: string, amount: number, disbursedOn: string) {
  const borrower = await createMember(fx, `${tag}-b`)
  const guarantor = await createMember(fx, `${tag}-g`)
  const { savingsId } = await openFundedSavings(fx, { memberId: borrower.id, productId, amount: amount / 2, valueDate: dayOffset(-400) })
  await openFundedSavings(fx, { memberId: guarantor.id, productId, amount, valueDate: dayOffset(-400) })
  const loan = await createDisbursedLoan(fx, { borrowerId: borrower.id, guarantorId: guarantor.id, amount, termMonths: 3, disbursedOn, approver, disburser })
  return { borrower, guarantor, loan, savingsId }
}

async function loanState(loanId: string) {
  return prisma.loan.findUniqueOrThrow({
    where: { id: loanId },
    include: { instalments: { orderBy: { instalmentNumber: 'asc' }, include: { penalties: true } } },
  })
}

async function receivable(loanId: string) {
  const agg = await prisma.journalLine.aggregate({
    where: { accountType: LedgerAccountType.LOAN_RECEIVABLE_PRINCIPAL, accountRefId: loanId },
    _sum: { debit: true, credit: true },
  })
  return Number(agg._sum.debit ?? 0) - Number(agg._sum.credit ?? 0)
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  productId = await createSavingsProduct(fx)
  approver = await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE])
  disburser = await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE, AdminPermission.TRANSACTIONS_REVIEW])
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 loan invariants', { timeout: 120_000 }, () => {
  it('penalties, a backdated receipt, its reversal and the final payoff keep every loan invariant', async () => {
    const { borrower, guarantor, loan } = await loanWithParties('flow', 120000, dayOffset(-100))
    expect(loan.status).toBe(LoanStatus.ACTIVE)
    expect(loan.instalments).toHaveLength(3)
    expect(await receivable(loan.id)).toBe(120000)

    // Own savings are locked while the loan is outstanding (D-02).
    const plan = await prisma.savings.findFirstOrThrow({ where: { userId: borrower.id } })
    await expect(requestSavingsWithdrawal({ memberId: borrower.id, savingsId: plan.id })).rejects.toMatchObject({ code: 'OWN_SAVINGS_LOCKED' })

    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id })
    let state = await loanState(loan.id)
    const assessedBefore = state.instalments.reduce((s, i) => s + Number(i.penaltyAssessed), 0)
    expect(assessedBefore).toBeGreaterThan(0)
    expect(await checkLoans(prisma, { memberIds: [borrower.id] })).toEqual([])

    // Re-running the engine is a no-op.
    let before = await financialFingerprint([borrower.id, guarantor.id])
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id })
    expect(await financialFingerprint([borrower.id, guarantor.id])).toEqual(before)

    // A receipt paid on instalment 1's due date settles it; its penalties are reversed by value date.
    const i1 = state.instalments[0]
    const firstDue = i1.dueDate.toISOString().slice(0, 10)
    const owed1 = Number(i1.principalDue) + Number(i1.interestDue)
    const backdated = await payReceipt(fx, {
      memberId: borrower.id,
      amount: owed1,
      valueDate: firstDue,
      confirmedById: disburser.id,
      targets: [{ targetType: AllocationTargetType.LOAN, targetId: loan.id, targetPeriodId: i1.id, requestedAmount: owed1 }],
    })
    state = await loanState(loan.id)
    expect(Number(state.instalments[0].penaltyAssessed)).toBe(0)
    expect(state.instalments[0].status).toBe(PaymentPeriodStatus.COMPLETED)
    // The other instalments can take the freed room up to the loan-wide cap, never beyond it.
    expect(state.instalments.reduce((s, i) => s + Number(i.penaltyAssessed), 0)).toBeLessThanOrEqual(assessedBefore)
    expect(assessedBefore).toBeLessThanOrEqual(12000) // 10 % of ₦120,000
    await expectInvariantsHold({ memberIds: [borrower.id, guarantor.id] })

    // Reversing it re-opens the instalment and re-accrues the penalties.
    await reversePayment({ paymentId: backdated.id, reason: 'Bank recalled the transfer', actor: ownerActor() })
    state = await loanState(loan.id)
    expect(state.instalments[0].status).not.toBe(PaymentPeriodStatus.COMPLETED)
    expect(Number(state.instalments[0].penaltyAssessed)).toBeGreaterThan(0)
    expect(await receivable(loan.id)).toBe(120000)
    await expectInvariantsHold({ memberIds: [borrower.id, guarantor.id] })

    // Pay everything owed today: the loan completes, the guarantee is released, nothing is receivable.
    const owedNow = state.instalments.reduce(
      (s, i) => s + Number(i.principalDue) + Number(i.interestDue) + Number(i.penaltyAssessed) - Number(i.principalPaid) - Number(i.interestPaid) - Number(i.penaltyPaid) - Number(i.penaltyWaived),
      0,
    )
    await payReceipt(fx, {
      memberId: borrower.id,
      amount: Math.round(owedNow * 100) / 100,
      confirmedById: disburser.id,
      targets: [{ targetType: AllocationTargetType.LOAN, targetId: loan.id, requestedAmount: Math.round(owedNow * 100) / 100 }],
    })
    state = await loanState(loan.id)
    expect(state.status).toBe(LoanStatus.COMPLETED)
    expect(await receivable(loan.id)).toBe(0)
    const guarantee = await prisma.guaranteeReservation.findFirstOrThrow({ where: { loanId: loan.id } })
    expect(guarantee.state).toBe(GuaranteeState.RELEASED)
    expect(guarantee.reservedAmount.toFixed(2)).toBe('0.00')

    before = await financialFingerprint([borrower.id, guarantor.id])
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id })
    expect(await financialFingerprint([borrower.id, guarantor.id])).toEqual(before)
    expect(await checkGuarantees(prisma, { memberIds: [borrower.id, guarantor.id] })).toEqual([])
    await expectInvariantsHold({ memberIds: [borrower.id, guarantor.id] })
  })

  it('penalties on a long-overdue loan stop exactly at the cap', async () => {
    const { borrower, guarantor, loan } = await loanWithParties('cap', 60000, dayOffset(-330))
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id })
    const state = await loanState(loan.id)
    const cap = calculatePenaltyCap(state.approvedAmount!, state.penaltyCapType!, state.penaltyCapValue!)
    const assessed = state.instalments.reduce((s, i) => s + Number(i.penaltyAssessed), 0)
    expect(assessed.toFixed(2)).toBe(cap.toFixed(2))
    expect(state.status).toBe(LoanStatus.OVERDUE)
    await expectInvariantsHold({ memberIds: [borrower.id, guarantor.id] })
  })

  it('the checks catch a paid amount with no allocation behind it (guards the guard)', async () => {
    const { borrower, loan } = await loanWithParties('drift', 30000, dayOffset(-5))
    const i1 = loan.instalments[0]
    await prisma.loanInstalment.update({ where: { id: i1.id }, data: { principalPaid: { increment: 100 } } })
    const codes = (await checkLoans(prisma, { memberIds: [borrower.id] })).map((v) => v.code)
    expect(codes).toContain('LOAN_ALLOCATION_MISMATCH')
    await prisma.loanInstalment.update({ where: { id: i1.id }, data: { principalPaid: { decrement: 100 } } })
    expect(await checkLoans(prisma, { memberIds: [borrower.id] })).toEqual([])
  })
})
