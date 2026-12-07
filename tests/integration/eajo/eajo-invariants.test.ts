/**
 * P5-01 e-ajo invariants (guide P5-01, Rev 2): for every participant netPayout = c×N − earlySlotPenalty
 * and advanceAmount = c×(N−s); the payout journal balances; no payout is ELIGIBLE unless the
 * payout-month contribution is settled; period paid amounts = ACTIVE allocations; penalties
 * assessed = un-reversed accruals ≤ the participant cap; liability − advance = contributions − paid
 * out; replays change nothing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))

import { prisma } from '@/lib/prisma'
import { AdminPermission, AllocationTargetType, EAjoPayoutStatus, UserRole } from '@/generated/prisma/enums'
import { calculateEAjoPayout } from '@/lib/domain/eajo-payout'
import { lagosToday } from '@/lib/domain/dates'
import { approveEAjoPayout, recordEAjoPayoutPaid } from '@/lib/services/eajo.service'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { checkEAjo } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import {
  createActiveEAjoGroup,
  createMember,
  createSavingsProduct,
  createStaff,
  dayOffset,
  ensureOwner,
  newFixture,
  openFundedSavings,
  OWNER_ID,
  ownerActor,
  payReceipt,
  storedFile,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'

const fx = newFixture('eajo')

async function periods(eajoMemberId: string) {
  return prisma.eAjoContributionPeriod.findMany({ where: { eajoMemberId }, orderBy: { periodNumber: 'asc' } })
}

async function contribute(memberId: string, eajoMemberId: string, periodNumbers: number[]) {
  const rows = (await periods(eajoMemberId)).filter((p) => periodNumbers.includes(p.periodNumber))
  const amount = rows.reduce((s, p) => s + Number(p.contributionDue), 0)
  return payReceipt(fx, {
    memberId,
    amount,
    targets: rows.map((p) => ({ targetType: AllocationTargetType.EAJO, targetId: eajoMemberId, targetPeriodId: p.id, requestedAmount: Number(p.contributionDue) })),
  })
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 e-ajo invariants', { timeout: 120_000 }, () => {
  it('payout figures, eligibility, penalties and the payout journal stay consistent through a cycle', async () => {
    const productId = await createSavingsProduct(fx)
    const guarantor = await createMember(fx, 'guarantor')
    await openFundedSavings(fx, { memberId: guarantor.id, productId, amount: 200000, valueDate: dayOffset(-300) })
    const a = await createMember(fx, 'slot1')
    const b = await createMember(fx, 'slot2')
    const c = await createMember(fx, 'slot4')
    const { participantIds } = await createActiveEAjoGroup(fx, {
      startDate: dayOffset(-75),
      participants: [
        { memberId: a.id, slot: 1, guarantorId: guarantor.id },
        { memberId: b.id, slot: 2, guarantorId: guarantor.id },
        { memberId: c.id, slot: 4, guarantorId: guarantor.id },
      ],
    })
    const [pa, pb, pc] = participantIds
    const everyone = [a.id, b.id, c.id, guarantor.id]

    // Payout figures follow §2.8 for every slot.
    for (const [id, slot] of [[pa, 1], [pb, 2], [pc, 4]] as const) {
      const payout = await prisma.eAjoPayout.findUniqueOrThrow({ where: { eajoMemberId: id } })
      const expected = calculateEAjoPayout({ monthlyContribution: 10000, totalSlots: 4, slotNumber: slot, earlySlotPenaltyPercent: payout.earlySlotPenaltyPercent })
      expect(payout.advanceAmount.toFixed(2)).toBe((10000 * (4 - slot)).toFixed(2))
      expect(payout.netPayout.toFixed(2)).toBe(expected.netPayout.toFixed(2))
      expect(payout.netPayout.toFixed(2)).toBe(payout.expectedPayout.minus(payout.earlySlotPenalty).toFixed(2))
    }

    // Unpaid months accrue penalties, never beyond the participant cap (₦1,500 fixed).
    for (const id of participantIds) await recalculateLateness({ obligationType: 'EAJO', obligationId: id })
    for (const id of participantIds) {
      const assessed = (await periods(id)).reduce((s, p) => s + Number(p.penaltyAssessed), 0)
      expect(assessed).toBeGreaterThan(0)
      expect(assessed).toBeLessThanOrEqual(1500)
    }
    await expectInvariantsHold({ memberIds: everyone })

    // B pays month 2 but not month 1: never ELIGIBLE. A pays months 1–3: ELIGIBLE.
    await contribute(b.id, pb, [2])
    expect((await prisma.eAjoPayout.findUniqueOrThrow({ where: { eajoMemberId: pb } })).status).not.toBe(EAjoPayoutStatus.ELIGIBLE)
    await contribute(a.id, pa, [1, 2, 3])
    const payoutA = await prisma.eAjoPayout.findUniqueOrThrow({ where: { eajoMemberId: pa } })
    expect(payoutA.status).toBe(EAjoPayoutStatus.ELIGIBLE)
    expect(await checkEAjo(prisma, { memberIds: everyone })).toEqual([])

    // Approve (owner) and pay (second staff member); the journal balances and a replay changes nothing.
    const payer = await createStaff(fx, 'payer', [AdminPermission.EAJO_PAYOUTS_MANAGE])
    await prisma.$transaction((tx) => approveEAjoPayout(tx, { payoutId: payoutA.id, actor: { id: OWNER_ID, role: UserRole.OWNER } }))
    const evidenceFileId = await storedFile(fx, payer.id)
    const pay = () =>
      prisma.$transaction((tx) =>
        recordEAjoPayoutPaid(tx, { payoutId: payoutA.id, actor: payer, valueDate: lagosToday(), bankReference: `${fx.prefix}-PAYOUT`, evidenceFileId }),
      )
    const paid = await pay()
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: paid.journalEntryId! } })
    const debit = lines.reduce((s, l) => s + Number(l.debit), 0)
    expect(debit).toBe(lines.reduce((s, l) => s + Number(l.credit), 0))
    expect(debit).toBe(40000) // c × N
    const before = await financialFingerprint(everyone)
    expect((await pay()).isReplay).toBe(true)
    expect(await financialFingerprint(everyone)).toEqual(before)

    // After the payout, A's last contribution clears the advance; B's receipt is reversed.
    await contribute(a.id, pa, [4])
    const bPayment = await contribute(b.id, pb, [1])
    await reversePayment({ paymentId: bPayment.id, reason: 'Bank recalled the transfer', actor: ownerActor() })
    for (const id of participantIds) await recalculateLateness({ obligationType: 'EAJO', obligationId: id })
    const again = await financialFingerprint(everyone)
    for (const id of participantIds) await recalculateLateness({ obligationType: 'EAJO', obligationId: id })
    expect(await financialFingerprint(everyone)).toEqual(again)
    await expectInvariantsHold({ memberIds: everyone })
  })
})
