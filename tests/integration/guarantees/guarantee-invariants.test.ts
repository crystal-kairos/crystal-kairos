/**
 * P5-01 guarantee invariants (guide P5-01, Rev 2): reservations never exceed the guarantor's eligible
 * savings, also when requests race; a plan in WITHDRAWAL_PENDING never counts as eligible; reserved
 * principal cannot be withdrawn; no member with an outstanding loan has withdrawn savings.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import { AdminPermission, GuaranteeState, SavingsStatus } from '@/generated/prisma/enums'
import { applyForLoan } from '@/lib/services/loans.service'
import { requestSavingsWithdrawal } from '@/lib/services/savings.service'
import { getGuarantorActiveReservations, getMemberEligibleSavingsPrincipal } from '@/lib/services/guarantees.service'
import { checkGuarantees } from '@/lib/invariants/financial-invariants'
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
} from '../../support/builders'
import { expectInvariantsHold } from '../../support/invariants'

const fx = newFixture('guarantees')
let productId: string

async function heldAgainst(guarantorId: string) {
  return (await getGuarantorActiveReservations(guarantorId)).toNumber()
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  productId = await createSavingsProduct(fx)
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 guarantee invariants', { timeout: 120_000 }, () => {
  it('racing loan applications never reserve more than the guarantor can cover', async () => {
    const guarantor = await createMember(fx, 'g')
    await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 50000, valueDate: dayOffset(-200) })
    const borrowers = [await createMember(fx, 'b1'), await createMember(fx, 'b2'), await createMember(fx, 'b3')]
    for (const b of borrowers) await openFundedSavings(fx, { memberId: b.id, productId, amount: 10000, valueDate: dayOffset(-200) })

    const results = await Promise.allSettled(
      borrowers.map((b) => applyForLoan({ memberId: b.id, requestedAmount: 60000, termMonths: 3, purpose: 'Shop stock', guarantorId: guarantor.id })),
    )
    const accepted = results.filter((r) => r.status === 'fulfilled')
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
    expect(accepted.length).toBeGreaterThan(0)
    for (const r of refused) expect(r.reason).toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    const perRequest = Number((accepted[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof applyForLoan>>>).value.reservation.requestedAmount)
    // Each needs ₦40,000 of support (₦60,000 − 2 × ₦10,000 own savings): only one fits in ₦50,000.
    expect(perRequest).toBe(40000)
    expect(accepted).toHaveLength(1)
    expect(await heldAgainst(guarantor.id)).toBeLessThanOrEqual((await getMemberEligibleSavingsPrincipal(guarantor.id)).toNumber())

    // Reserved principal cannot be withdrawn from under the guarantee.
    const plan = await prisma.savings.findFirstOrThrow({ where: { userId: guarantor.id } })
    await expect(requestSavingsWithdrawal({ memberId: guarantor.id, savingsId: plan.id })).rejects.toMatchObject({ code: 'SAVINGS_ENCUMBERED' })
    expect(await checkGuarantees(prisma, { memberIds: [guarantor.id, ...borrowers.map((b) => b.id)] })).toEqual([])
  })

  it('a plan in WITHDRAWAL_PENDING is never counted as capacity', async () => {
    const guarantor = await createMember(fx, 'pending-g')
    const keep = await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 20000, valueDate: dayOffset(-200) })
    const leaving = await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 80000, valueDate: dayOffset(-200) })
    expect((await getMemberEligibleSavingsPrincipal(guarantor.id)).toFixed(2)).toBe('100000.00')
    await requestSavingsWithdrawal({ memberId: guarantor.id, savingsId: leaving.savingsId })
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: leaving.savingsId } })).status).toBe(SavingsStatus.WITHDRAWAL_PENDING)
    expect((await getMemberEligibleSavingsPrincipal(guarantor.id)).toFixed(2)).toBe('20000.00')
    expect(keep.savingsId).toBeTruthy()

    const borrower = await createMember(fx, 'pending-b')
    await openFundedSavings(fx, { memberId: borrower.id, productId, amount: 10000, valueDate: dayOffset(-200) })
    // Needs more support than the ₦20,000 still eligible: refused although ₦100,000 is saved.
    await expect(
      applyForLoan({ memberId: borrower.id, requestedAmount: 80000, termMonths: 3, purpose: 'Shop stock', guarantorId: guarantor.id }),
    ).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    expect(await heldAgainst(guarantor.id)).toBe(0)
    await expectInvariantsHold({ memberIds: [guarantor.id, borrower.id] })
  })

  it('no member with an outstanding loan has withdrawn savings; the guarantee holds until the loan is repaid', async () => {
    const approver = await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE])
    const disburser = await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE])
    const borrower = await createMember(fx, 'lien-b')
    const guarantor = await createMember(fx, 'lien-g')
    const own = await openFundedSavings(fx, { memberId: borrower.id, productId, amount: 30000, valueDate: dayOffset(-200) })
    await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 60000, valueDate: dayOffset(-200) })
    const loan = await createDisbursedLoan(fx, { borrowerId: borrower.id, guarantorId: guarantor.id, amount: 60000, termMonths: 3, approver, disburser })

    await expect(requestSavingsWithdrawal({ memberId: borrower.id, savingsId: own.savingsId })).rejects.toMatchObject({ code: 'OWN_SAVINGS_LOCKED' })
    const reservation = await prisma.guaranteeReservation.findFirstOrThrow({ where: { loanId: loan.id } })
    expect(reservation.state).toBe(GuaranteeState.CONSENTED)
    expect(reservation.reservedAmount.lte(reservation.consentedAmount)).toBe(true)
    expect(await heldAgainst(guarantor.id)).toBeLessThanOrEqual((await getMemberEligibleSavingsPrincipal(guarantor.id)).toNumber())

    // Guards the guard: a withdrawal recorded behind the lien's back is reported.
    await prisma.savings.update({
      where: { id: own.savingsId },
      data: { status: SavingsStatus.WITHDRAWAL_PENDING, withdrawalKind: 'EARLY', withdrawalRequestedAt: new Date() },
    })
    expect((await checkGuarantees(prisma, { memberIds: [borrower.id] })).map((v) => v.code)).toContain('SAVINGS_WITHDRAWN_UNDER_LIEN')
    await prisma.savings.update({
      where: { id: own.savingsId },
      data: { status: SavingsStatus.ACTIVE, withdrawalKind: null, withdrawalRequestedAt: null },
    })
    await expectInvariantsHold({ memberIds: [borrower.id, guarantor.id] })
  })
})
