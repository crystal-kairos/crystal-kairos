/**
 * P5-01 recovery invariants (guide P5-01, Rev 2): no recovery is executed without an approved case
 * and a satisfied notice period (and dual control); executing, replaying, waiving and reversing a
 * recovery keep the wallet, savings (lots − recovered principal), loan and penalty ledgers consistent.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import { AdminPermission, RecoveryCaseStatus, RecoveryObligationType } from '@/generated/prisma/enums'
import { lagosToday } from '@/lib/domain/dates'
import { advanceCase, executeRecovery, issueFinalNotice, openCaseIfEligible, waivePenalties } from '@/lib/services/recovery.service'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { checkRecoveryExecutions } from '@/lib/invariants/financial-invariants'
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
  topUpWallet,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'

const fx = newFixture('recovery')

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 recovery invariants', { timeout: 120_000 }, () => {
  it('notice → deadline → dual-controlled execution from wallet and own savings, replay, waiver and reversal', async () => {
    const productId = await createSavingsProduct(fx)
    const approver = await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE])
    const disburser = await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE])
    const manager = await createStaff(fx, 'manager', [AdminPermission.RECOVERY_MANAGE, AdminPermission.RECOVERY_EXECUTE, AdminPermission.PENALTY_WAIVE])
    const executor = await createStaff(fx, 'executor', [AdminPermission.RECOVERY_EXECUTE])
    const borrower = await createMember(fx, 'borrower')
    const guarantor = await createMember(fx, 'guarantor')
    const own = await openFundedSavings(fx, { memberId: borrower.id, productId, amount: 40000, valueDate: dayOffset(-300) })
    await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 60000, valueDate: dayOffset(-300) })
    const loan = await createDisbursedLoan(fx, { borrowerId: borrower.id, guarantorId: guarantor.id, amount: 60000, termMonths: 3, disbursedOn: dayOffset(-60), approver, disburser })
    await topUpWallet(fx, borrower.id, 3000)
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id })
    const parties = [borrower.id, guarantor.id]

    const inst1 = loan.instalments[0]
    const opened = await prisma.$transaction((tx) =>
      openCaseIfEligible(tx, { obligationType: RecoveryObligationType.LOAN_INSTALMENT, obligationId: inst1.id }),
    )
    expect(opened.caseId).toBeTruthy()
    const caseId = opened.caseId!
    const execute = () => executeRecovery({ caseId, staff: executor, attemptNumber: 1, confirmGuarantorStage: false, today: lagosToday() })

    // No execution before the notice, nor before its deadline has passed.
    await expect(execute()).rejects.toMatchObject({ code: 'NOT_READY_FOR_EXECUTION' })
    const notice = await issueFinalNotice({ caseId, staff: manager, today: dayOffset(-10) })
    expect(notice.noticeDeadline).toBe(dayOffset(-3))
    await prisma.$transaction((tx) => advanceCase(tx, { caseId, asOf: notice.noticeDeadline }))
    expect((await prisma.recoveryCase.findUniqueOrThrow({ where: { id: caseId } })).status).toBe(RecoveryCaseStatus.NOTICE_ISSUED)
    await prisma.$transaction((tx) => advanceCase(tx, { caseId, asOf: lagosToday() }))
    expect((await prisma.recoveryCase.findUniqueOrThrow({ where: { id: caseId } })).status).toBe(RecoveryCaseStatus.READY_FOR_EXECUTION)
    // The notice issuer may not also execute while a second eligible user exists (A-19).
    await expect(
      executeRecovery({ caseId, staff: manager, attemptNumber: 1, confirmGuarantorStage: false, today: lagosToday() }),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })

    // A partial waiver keeps the penalty ledger in step.
    await waivePenalties({ caseId, staff: manager, reason: 'Goodwill for a first late payment', amount: '100', today: lagosToday() })
    await expectInvariantsHold({ memberIds: parties })

    const result = await execute()
    expect(result.wallet.toFixed(2)).toBe('3000.00')
    expect(result.ownSavings.gt(0)).toBe(true)
    expect((await getWalletSummary(borrower.id)).totalBalance.toFixed(2)).toBe('0.00')
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: own.savingsId } })
    expect(plan.currentBalance.toFixed(2)).toBe((40000 - result.ownSavings.toNumber()).toFixed(2))
    expect(await checkRecoveryExecutions(prisma, { memberIds: parties })).toEqual([])
    await expectInvariantsHold({ memberIds: parties })

    // Replaying the same attempt moves nothing.
    const before = await financialFingerprint(parties)
    expect((await execute()).idempotentReplay).toBe(true)
    expect(await financialFingerprint(parties)).toEqual(before)

    // Reversing the own-savings step restores the savings principal (lot freed again).
    const toReverse = (await prisma.recoveryFunding.findFirstOrThrow({ where: { caseId, source: 'OWN_SAVINGS' } })).paymentId!
    await reversePayment({ paymentId: toReverse, reason: 'Recovery taken from the wrong plan', actor: ownerActor() })
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: own.savingsId } })).currentBalance.toFixed(2)).toBe('40000.00')
    await expectInvariantsHold({ memberIds: parties })
  })
})
