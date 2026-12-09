/**
 * UF-10: member detail mini-dashboard (admin) and editing the old membership number.
 * - `getMemberOverviewForStaff` returns only the cards the viewer's permissions allow and real
 *   figures from the services (wallet, savings, loans with next instalment/overdue, guarantees).
 * - `updateLegacyMembershipNumberAction`: MEMBERS_CREATE or OWNER; unique ignoring case (field
 *   error); every change audited with old and new value; saving the same value changes nothing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const sessionHolder: { session: unknown } = { session: null }
vi.mock('@/auth', () => ({ auth: vi.fn(async () => sessionHolder.session) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import { AdminPermission, GuaranteeState, UserRole } from '@/generated/prisma/enums'
import { AuditAction } from '@/lib/services/audit.service'
import { getMemberOverviewForStaff } from '@/models/members/query'
import { updateLegacyMembershipNumberAction } from '@/models/members/legacy-number-actions'
import type { StaffActor } from '@/lib/authz/guards'
import { assertIsolatedTestDatabase } from '../support/test-db'
import {
  createDisbursedLoan,
  createMember,
  createSavingsProduct,
  createStaff,
  dayOffset,
  ensureOwner,
  newFixture,
  openFundedSavings,
  OWNER_ID,
  topUpWallet,
} from '../support/builders'

const fx = newFixture('uf10')

function signInAs(user: { id: string; email: string; name: string; role: UserRole | string; sessionVersion?: number }) {
  sessionHolder.session = {
    user: { id: user.id, email: user.email, name: user.name, role: user.role, sessionVersion: user.sessionVersion ?? 1 },
  }
}

async function signInOwner() {
  const owner = await prisma.user.findUniqueOrThrow({
    where: { id: OWNER_ID },
    select: { id: true, email: true, name: true, role: true, sessionVersion: true },
  })
  signInAs(owner)
}

let borrowerId: string
let guarantorId: string
let membershipNumber: string
let loansReader: StaffActor
let membersReader: StaffActor
let loansOnly: StaffActor
let editor: StaffActor
let loanId: string

async function giveMembership(userId: string, num: string, legacy: string | null = null) {
  await prisma.membership.create({
    data: { userId, membershipNumber: num, legacyMembershipNumber: legacy, status: 'APPROVED', approvedAt: new Date() },
  })
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  const productId = await createSavingsProduct(fx)
  const approver = await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE])
  const disburser = await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE, AdminPermission.TRANSACTIONS_REVIEW])
  loansReader = await createStaff(fx, 'loans-reader', [AdminPermission.MEMBERS_READ, AdminPermission.LOANS_READ])
  membersReader = await createStaff(fx, 'members-reader', [AdminPermission.MEMBERS_READ])
  loansOnly = await createStaff(fx, 'loans-only', [AdminPermission.LOANS_READ])
  editor = await createStaff(fx, 'editor', [AdminPermission.MEMBERS_CREATE])

  const borrower = await createMember(fx, 'borrower')
  const guarantor = await createMember(fx, 'guarantor')
  borrowerId = borrower.id
  guarantorId = guarantor.id
  const suffix = fx.prefix.slice(-10)
  membershipNumber = `UF10-${suffix}-B`
  await giveMembership(borrowerId, membershipNumber)
  await giveMembership(guarantorId, `UF10-${suffix}-G`)

  await openFundedSavings(fx, { memberId: borrowerId, productId, amount: 50_000, valueDate: dayOffset(-400) })
  await openFundedSavings(fx, { memberId: guarantorId, productId, amount: 200_000, valueDate: dayOffset(-400) })
  // Disbursed 40 days ago on a 3-month term: instalment 1 (due about 10 days ago) is overdue.
  const loan = await createDisbursedLoan(fx, {
    borrowerId,
    guarantorId,
    amount: 100_000,
    termMonths: 3,
    disbursedOn: dayOffset(-40),
    approver,
    disburser,
  })
  loanId = loan.id
  await topUpWallet(fx, borrowerId, 5_000)
}, 120_000)

afterAll(async () => {
  await prisma.$disconnect()
})

describe('getMemberOverviewForStaff', () => {
  it('gives the OWNER every card with real figures', async () => {
    await signInOwner()
    const res = await getMemberOverviewForStaff(borrowerId)
    expect(res.success).toBe(true)
    if (!res.success) return
    const { access, overview, member } = res.data
    expect(member.membershipNumber).toBe(membershipNumber)
    expect(Object.values(access.sections).every(Boolean)).toBe(true)
    expect(overview.errors).toEqual({})

    expect(overview.wallet?.totalBalance).toBe(5_000)
    expect(overview.wallet?.availableBalance).toBe(5_000)
    expect(overview.wallet?.heldBalance).toBe(0)
    expect(overview.wallet?.activity?.length).toBeGreaterThan(0)
    expect(overview.wallet?.activity?.length).toBeLessThanOrEqual(5)
    expect(overview.wallet?.activity?.some((a) => a.amount === 5_000 && a.direction === 'RECEIPT')).toBe(true)

    expect(overview.savings?.openCount).toBe(1)
    expect(overview.savings?.totalBalance).toBe(50_000)
    expect(overview.savings?.viewAllHref).toMatch(/^\/admin\/savings\?q=/)

    const loans = overview.loans!
    expect(loans.openCount).toBe(1)
    expect(loans.viewAllHref).toBe(`/admin/loans?q=${encodeURIComponent(membershipNumber)}`)
    const row = loans.loans[0]
    expect(row.id).toBe(loanId)
    expect(row.principal).toBe(100_000)
    // Flat 5 %/month on 100,000 for 3 months = 115,000 (plus any penalty) owed, nothing paid yet.
    expect(row.outstanding).toBeGreaterThanOrEqual(115_000)
    expect(loans.totalOutstanding).toBe(row.outstanding)
    expect(row.nextInstalment?.number).toBe(1)
    expect(row.overdueInstalments).toBeGreaterThanOrEqual(1)

    expect(overview.eajo?.count).toBe(0)
    expect(overview.guarantees?.count).toBe(0)
    expect(overview.openItems?.receipts?.count).toBe(0)
    expect(overview.openItems?.withdrawals?.count).toBe(0)
  })

  it("lists the guarantor's live loan guarantee with the reserved amount", async () => {
    await signInOwner()
    const res = await getMemberOverviewForStaff(guarantorId)
    expect(res.success).toBe(true)
    if (!res.success) return
    const g = res.data.overview.guarantees!
    expect(g.count).toBe(1)
    expect(g.guarantees[0]).toMatchObject({ type: 'LOAN', state: GuaranteeState.CONSENTED, href: `/admin/loans/${loanId}` })
    // Consented to the whole loan; the borrower's own savings cover it, so nothing is reserved now.
    expect(g.guarantees[0].amount).toBe(100_000)
    const held = await prisma.guaranteeReservation.findUniqueOrThrow({ where: { id: g.guarantees[0].id } })
    expect(g.guarantees[0].reserved).toBe(Number(held.reservedAmount))
    expect(g.totalReserved).toBe(Number(held.reservedAmount))
    expect(g.usage).toEqual([])
  })

  it('reads only the cards the viewer may see', async () => {
    signInAs(loansReader)
    const res = await getMemberOverviewForStaff(borrowerId)
    expect(res.success).toBe(true)
    if (!res.success) return
    const { access, overview } = res.data
    expect(access.sections).toMatchObject({ loans: true, guarantees: true, wallet: false, savings: false, eajo: false, openItems: false })
    expect(overview.loans?.openCount).toBe(1)
    expect(overview.wallet).toBeNull()
    expect(overview.savings).toBeNull()
    expect(overview.eajo).toBeNull()
    expect(overview.openItems).toBeNull()
    expect(access.canEditLegacyNumber).toBe(false)
  })

  it('shows no money card to MEMBERS_READ-only staff', async () => {
    signInAs(membersReader)
    const res = await getMemberOverviewForStaff(borrowerId)
    expect(res.success).toBe(true)
    if (!res.success) return
    expect(Object.values(res.data.access.sections).some(Boolean)).toBe(false)
    const { wallet, savings, loans, eajo, guarantees, openItems } = res.data.overview
    expect([wallet, savings, loans, eajo, guarantees, openItems].every((c) => c === null)).toBe(true)
  })

  it('refuses staff who cannot open the member page, members, and staff targets', async () => {
    signInAs(loansOnly)
    expect((await getMemberOverviewForStaff(borrowerId)).success).toBe(false)

    const borrower = await prisma.user.findUniqueOrThrow({ where: { id: borrowerId } })
    signInAs(borrower)
    const asMember = await getMemberOverviewForStaff(borrowerId)
    expect(asMember.success).toBe(false)

    await signInOwner()
    const staffTarget = await getMemberOverviewForStaff(loansReader.id)
    expect(staffTarget.success).toBe(false)
    if (!staffTarget.success) expect(staffTarget.code).toBe('STAFF_CANNOT_BE_MEMBER')
  })
})

describe('updateLegacyMembershipNumberAction', () => {
  const legacy = () => `OLD-${fx.prefix.slice(-10)}`

  async function events() {
    return prisma.auditEvent.findMany({
      where: { affectedUserId: borrowerId, action: AuditAction.MEMBER_LEGACY_NUMBER_CHANGED },
      orderBy: { createdAt: 'asc' },
    })
  }

  it('refuses staff without MEMBERS_CREATE', async () => {
    signInAs(membersReader)
    const res = await updateLegacyMembershipNumberAction(borrowerId, 'X-1')
    expect(res.success).toBe(false)
    expect(await events()).toHaveLength(0)
  })

  it('adds, corrects and removes the old number, auditing old and new value each time', async () => {
    signInAs(editor)
    const added = await updateLegacyMembershipNumberAction(borrowerId, `  ${legacy()}  `)
    expect(added).toMatchObject({ success: true, data: { changed: true, previous: null, current: legacy() } })

    const corrected = await updateLegacyMembershipNumberAction(borrowerId, `${legacy()}-A`)
    expect(corrected).toMatchObject({ success: true, data: { changed: true, previous: legacy(), current: `${legacy()}-A` } })

    // The same value again changes nothing and writes no event.
    const same = await updateLegacyMembershipNumberAction(borrowerId, `${legacy()}-A`)
    expect(same).toMatchObject({ success: true, data: { changed: false } })

    await signInOwner()
    const removed = await updateLegacyMembershipNumberAction(borrowerId, '   ')
    expect(removed).toMatchObject({ success: true, data: { changed: true, previous: `${legacy()}-A`, current: null } })

    const m = await prisma.membership.findUniqueOrThrow({ where: { userId: borrowerId } })
    expect(m.legacyMembershipNumber).toBeNull()
    expect(m.membershipNumber).toBe(membershipNumber)

    const log = await events()
    expect(log).toHaveLength(3)
    expect(log.map((e) => (e.metadata as { change: string }).change)).toEqual(['ADDED', 'CORRECTED', 'REMOVED'])
    expect(log[1].beforeState).toEqual({ legacyMembershipNumber: legacy() })
    expect(log[1].afterState).toEqual({ legacyMembershipNumber: `${legacy()}-A` })
    expect(log[0].actorId).toBe(editor.id)
    expect(log[2].actorId).toBe(OWNER_ID)
  })

  it("gives a field error for another member's number, ignoring case", async () => {
    signInAs(editor)
    expect((await updateLegacyMembershipNumberAction(guarantorId, `${legacy()}-g`)).success).toBe(true)
    const clash = await updateLegacyMembershipNumberAction(borrowerId, `${legacy()}-G`.toLowerCase())
    expect(clash.success).toBe(false)
    if (!clash.success) {
      expect(clash.code).toBe('CONFLICT')
      expect(clash.fieldErrors?.legacyMembershipNumber?.[0]).toMatch(/already has this old membership number/)
    }
    const m = await prisma.membership.findUniqueOrThrow({ where: { userId: borrowerId } })
    expect(m.legacyMembershipNumber).toBeNull()
  })

  it('rejects invalid values with a field error and refuses staff targets', async () => {
    signInAs(editor)
    const tooLong = await updateLegacyMembershipNumberAction(borrowerId, 'x'.repeat(65))
    expect(tooLong.success).toBe(false)
    if (!tooLong.success) expect(tooLong.fieldErrors?.legacyMembershipNumber).toBeDefined()

    const staff = await updateLegacyMembershipNumberAction(loansReader.id, 'S-1')
    expect(staff.success).toBe(false)
    if (!staff.success) expect(staff.code).toBe('STAFF_CANNOT_BE_MEMBER')
  })
})
