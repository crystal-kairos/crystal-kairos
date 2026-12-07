/**
 * P5-01 people-and-records invariants (guide P5-01, Rev 2): one member cannot read another member's
 * private data; deactivating a member preserves their financial history; staff never hold member
 * records or balances (D-15); every schedule/value date column is a calendar date.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({
  current: null as null | { user: { id: string; email: string; name: string; role: string; sessionVersion: number } },
}))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => session.current) }))
vi.mock('@/models/members/actions', async (orig) => ({
  ...(await orig<typeof import('@/models/members/actions')>()),
  getSessionHelper: vi.fn(async () => session.current),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import { AdminPermission, AllocationTargetType, SavingsFrequency, SavingsType, UserDeactivationReason, UserRole } from '@/generated/prisma/enums'
import { getUserLedgerBalances } from '@/models/transactions/actions'
import { getMemberSavingsPlans, getSavingsPlanById } from '@/models/savings/query'
import { getLoanPlanById, getLoanPayoutAccount, getMyLoanGuaranteeRequests } from '@/models/loans/query'
import { getMemberWalletPage } from '@/models/wallet/query'
import { deactivateUserAction } from '@/models/members/actions'
import { createPaymentSubmission } from '@/lib/services/payments.service'
import { checkFinancialInvariants, checkStaffAndRecords } from '@/lib/invariants/financial-invariants'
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
  payReceipt,
  topUpWallet,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'

const fx = newFixture('members')

function signInAs(user: { id: string; email: string; name: string; role: string } | null) {
  session.current = user ? { user: { ...user, sessionVersion: 1 } } : null
}

/** Denied = throws, or returns `{ success: false }`, `null` or nothing. Never the other member's data. */
async function expectDenied(read: () => Promise<unknown>, secret: string) {
  let result: unknown
  try {
    result = await read()
  } catch {
    return
  }
  if (result && typeof result === 'object' && 'success' in result) expect((result as { success: boolean }).success).toBe(false)
  else expect(result ?? null).toBeNull()
  expect(JSON.stringify(result ?? null)).not.toContain(secret)
}

let a: Awaited<ReturnType<typeof createMember>>
let b: Awaited<ReturnType<typeof createMember>>
let bSavingsId: string
let bLoanId: string

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  const productId = await createSavingsProduct(fx)
  a = await createMember(fx, 'a')
  b = await createMember(fx, 'b')
  const guarantor = await createMember(fx, 'g')
  await openFundedSavings(fx, { memberId: a.id, productId, amount: 15000, valueDate: dayOffset(-60) })
  bSavingsId = (await openFundedSavings(fx, { memberId: b.id, productId, amount: 40000, valueDate: dayOffset(-60) })).savingsId
  await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 60000, valueDate: dayOffset(-60) })
  await topUpWallet(fx, b.id, 2500)
  const approver = await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE])
  const disburser = await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE])
  const loan = await createDisbursedLoan(fx, { borrowerId: b.id, guarantorId: guarantor.id, amount: 60000, termMonths: 3, disbursedOn: dayOffset(-40), approver, disburser })
  bLoanId = loan.id
  await payReceipt(fx, {
    memberId: b.id,
    amount: 10000,
    targets: [{ targetType: AllocationTargetType.LOAN, targetId: loan.id, requestedAmount: 10000 }],
  })
})

afterAll(async () => {
  signInAs(null)
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 people and records', { timeout: 120_000 }, () => {
  it("one member cannot read another member's private data", async () => {
    signInAs(a)
    // The member can read their own records …
    const own = await getUserLedgerBalances(a.id)
    expect((own as { success: boolean }).success).toBe(true)
    // … but none of B's, whatever id they put in the request.
    await expectDenied(() => getUserLedgerBalances(b.id), bSavingsId)
    await expectDenied(() => getMemberSavingsPlans(b.id), bSavingsId)
    await expectDenied(() => getSavingsPlanById(bSavingsId), bSavingsId)
    await expectDenied(() => getLoanPlanById(bLoanId), bLoanId)
    await expectDenied(() => getMemberWalletPage(b.id), b.id)
    await expectDenied(() => getMyLoanGuaranteeRequests(b.id), bLoanId)
    const bAccount = await prisma.bankAccount.findFirstOrThrow({ where: { userId: b.id } })
    await expectDenied(() => getLoanPayoutAccount(b.id), bAccount.accountNumber)
    signInAs(null)
    await expectDenied(() => getSavingsPlanById(bSavingsId), bSavingsId)
  })

  it('deactivating a member preserves their financial history', async () => {
    const admin = await createStaff(fx, 'members-admin', [AdminPermission.MEMBERS_APPROVE])
    const before = await financialFingerprint([b.id])
    const auditBefore = await prisma.auditEvent.count({ where: { affectedUserId: b.id } })
    signInAs(admin)
    const res = await deactivateUserAction({ userId: b.id, reason: UserDeactivationReason.ADMIN_ACTION, notes: 'P5-01' })
    expect(res.success, (res as { error?: string }).error).toBe(true)
    signInAs(null)

    const user = await prisma.user.findUniqueOrThrow({ where: { id: b.id } })
    expect(user.isActive).toBe(false)
    expect(await financialFingerprint([b.id])).toEqual(before) // nothing deleted, nothing moved
    expect(await prisma.auditEvent.count({ where: { affectedUserId: b.id } })).toBeGreaterThan(auditBefore)
    expect((await checkFinancialInvariants({ memberIds: [b.id] })).violations).toEqual([])
    // A deactivated member cannot start new money movements.
    await expect(
      createPaymentSubmission({
        memberId: b.id,
        claimedAmount: 1000,
        paidOn: dayOffset(0),
        targets: [{ targetType: AllocationTargetType.SAVINGS, targetId: bSavingsId, requestedAmount: 1000 }],
      }),
    ).rejects.toMatchObject({ code: 'MEMBER_INACTIVE' })
  })

  it('staff never hold member records or balances (D-15), and the check notices when they do', async () => {
    const staff = await createStaff(fx, 'plain-staff', [])
    expect(await checkStaffAndRecords(prisma, { memberIds: [...fx.staffIds, ...fx.memberIds] })).toEqual([])
    const wrong = await prisma.savings.create({
      data: {
        userId: staff.id,
        savingsType: SavingsType.STAGGERED,
        frequency: SavingsFrequency.ONCE,
        durationMonths: 6,
        ratePercentSnapshot: 12,
        rateVersionSnapshot: 1,
      },
    })
    expect((await checkStaffAndRecords(prisma, { memberIds: [staff.id] })).map((v) => v.code)).toEqual(['STAFF_HAS_MEMBER_RECORDS'])
    await prisma.savings.delete({ where: { id: wrong.id } })
    expect(staff.role).toBe(UserRole.ADMIN)
  })

  it('every schedule, value and posting date column is a calendar date', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND column_name IN ('dueDate', 'valueDate', 'effectiveDate', 'startDate', 'maturityDate', 'accrualDate', 'penaltyDate', 'eventDate')`
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.filter((r) => r.data_type !== 'date')).toEqual([])
  })
})
