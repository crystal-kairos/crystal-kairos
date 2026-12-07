/**
 * P5-01 wallet invariants (guide P5-01, Rev 2): wallet balance = Σ wallet journal lines;
 * `availableWallet = wallet − open withdrawal holds ≥ 0` always, also under concurrent requests;
 * replaying a wallet application or a payout changes nothing; automatic application never pays savings.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

import { prisma } from '@/lib/prisma'
import { AdminPermission, LedgerAccountType, WalletWithdrawalStatus } from '@/generated/prisma/enums'
import { applyWallet, getWalletSummary } from '@/lib/services/wallet.service'
import {
  approveWalletWithdrawal,
  cancelWalletWithdrawal,
  recordWalletWithdrawalPaid,
  rejectWalletWithdrawal,
  requestWalletWithdrawal,
} from '@/lib/services/withdrawal.service'
import { checkWallets } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import { createMember, createSavingsProduct, createStaff, ensureOwner, newFixture, openFundedSavings, storedFile, topUpWallet } from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'
import { lagosToday } from '@/lib/domain/dates'

const fx = newFixture('wallet')
let productId: string

async function ledgerWallet(memberId: string) {
  const agg = await prisma.journalLine.aggregate({
    where: { memberId, accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY },
    _sum: { debit: true, credit: true },
  })
  return Number(agg._sum.credit ?? 0) - Number(agg._sum.debit ?? 0)
}

async function expectWalletConsistent(memberId: string) {
  const s = await getWalletSummary(memberId)
  expect(s.totalBalance.toNumber()).toBe(await ledgerWallet(memberId))
  expect(s.availableBalance.toNumber()).toBeGreaterThanOrEqual(0)
  expect(s.totalBalance.toNumber()).toBeGreaterThanOrEqual(0)
  return s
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

describe('P5-01 wallet invariants', { timeout: 60_000 }, () => {
  it('holds and concurrent withdrawal requests never take the available wallet below zero', async () => {
    const member = await createMember(fx, 'holds')
    await topUpWallet(fx, member.id, 5000)
    const first = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, { memberId: member.id, amount: 3000, idempotencyKey: `${fx.prefix}-w1` }),
    )
    let s = await expectWalletConsistent(member.id)
    expect(s.totalBalance.toFixed(2)).toBe('5000.00')
    expect(s.availableBalance.toFixed(2)).toBe('2000.00')

    await expect(
      prisma.$transaction((tx) => requestWalletWithdrawal(tx, { memberId: member.id, amount: 2500, idempotencyKey: `${fx.prefix}-w2` })),
    ).rejects.toMatchObject({ statusCode: 422 })

    // Three concurrent ₦1,500 requests against ₦2,000 available: at most one is accepted.
    const results = await Promise.allSettled(
      [1, 2, 3].map((k) =>
        prisma.$transaction((tx) => requestWalletWithdrawal(tx, { memberId: member.id, amount: 1500, idempotencyKey: `${fx.prefix}-c${k}` })),
      ),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    s = await expectWalletConsistent(member.id)
    expect(s.availableBalance.toFixed(2)).toBe('500.00')
    expect(await checkWallets(prisma, { memberIds: [member.id] })).toEqual([])

    // Paying the first under dual control moves money once; replays change nothing.
    const approver = await createStaff(fx, 'approver', [AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    const payer = await createStaff(fx, 'payer', [AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    const withdrawalId = first.id
    await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId, actor: approver }))
    const evidenceFileId = await storedFile(fx, payer.id)
    const pay = () =>
      prisma.$transaction((tx) =>
        recordWalletWithdrawalPaid(tx, { withdrawalId, actor: payer, valueDate: lagosToday(), bankReference: `${fx.prefix}-TRF`, evidenceFileId }),
      )
    await pay()
    s = await expectWalletConsistent(member.id)
    expect(s.totalBalance.toFixed(2)).toBe('2000.00')
    expect(s.availableBalance.toFixed(2)).toBe('500.00') // the payout ends its own hold: available does not move
    const before = await financialFingerprint([member.id])
    const replay = await pay()
    expect(replay.isReplay).toBe(true)
    expect(await financialFingerprint([member.id])).toEqual(before)
    expect(await prisma.journalEntry.count({ where: { idempotencyKey: { startsWith: `wallet-withdrawal-paid:${withdrawalId}` } } })).toBe(1)

    // Rejecting the other request releases its hold.
    const open = await prisma.walletWithdrawal.findFirstOrThrow({ where: { memberId: member.id, status: WalletWithdrawalStatus.REQUESTED } })
    await prisma.$transaction((tx) => rejectWalletWithdrawal(tx, { withdrawalId: open.id, actor: approver, reason: 'Member asked to cancel' }))
    s = await expectWalletConsistent(member.id)
    expect(s.availableBalance.toFixed(2)).toBe('2000.00')
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('a wallet application can only spend what is available, and its replay changes nothing', async () => {
    const member = await createMember(fx, 'apply')
    const { savingsId } = await openFundedSavings(fx, { memberId: member.id, productId, amount: 10000 })
    await topUpWallet(fx, member.id, 4000)
    const hold = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, { memberId: member.id, amount: 1500, idempotencyKey: `${fx.prefix}-hold` }),
    )

    // ₦2,500 is available: an explicit ₦3,000 request is refused and changes nothing …
    const untouched = await financialFingerprint([member.id])
    await expect(
      applyWallet({
        memberId: member.id,
        mode: 'MEMBER',
        requestedAmount: 3000,
        targets: [{ targetType: 'SAVINGS', targetId: savingsId }],
        idempotencyKey: `${fx.prefix}-too-much`,
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' })
    expect(await financialFingerprint([member.id])).toEqual(untouched)
    // … while ₦2,000 (as the savings action sends it) is paid exactly.
    await applyWallet({
      memberId: member.id,
      mode: 'MEMBER',
      requestedAmount: 2000,
      targets: [{ targetType: 'SAVINGS', targetId: savingsId, allocatedAmount: 2000 }],
      idempotencyKey: `${fx.prefix}-capped`,
    })
    let s = await expectWalletConsistent(member.id)
    expect(s.availableBalance.toFixed(2)).toBe('500.00')
    await prisma.$transaction((tx) => cancelWalletWithdrawal(tx, { withdrawalId: hold.id, memberId: member.id }))
    s = await expectWalletConsistent(member.id)
    expect(s.availableBalance.toFixed(2)).toBe('2000.00')

    const key = `${fx.prefix}-apply-${member.id}`
    const spend = () =>
      applyWallet({
        memberId: member.id,
        mode: 'MEMBER',
        requestedAmount: 1000,
        targets: [{ targetType: 'SAVINGS', targetId: savingsId, allocatedAmount: 1000 }],
        idempotencyKey: key,
      })
    const walletBefore = (await getWalletSummary(member.id)).totalBalance
    await spend()
    s = await expectWalletConsistent(member.id)
    expect(walletBefore.minus(s.totalBalance).toFixed(2)).toBe('1000.00')
    const before = await financialFingerprint([member.id])
    await spend()
    expect(await financialFingerprint([member.id])).toEqual(before)
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('automatic application never pays savings', async () => {
    const member = await createMember(fx, 'auto')
    const { savingsId } = await openFundedSavings(fx, { memberId: member.id, productId, amount: 5000 })
    await topUpWallet(fx, member.id, 2000)
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: savingsId } })
    await applyWallet({ memberId: member.id, mode: 'AUTO', idempotencyKey: `${fx.prefix}-auto-${member.id}` })
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: savingsId } })).currentBalance.toFixed(2)).toBe(plan.currentBalance.toFixed(2))
    expect((await getWalletSummary(member.id)).totalBalance.toFixed(2)).toBe('2000.00')
    await expectInvariantsHold({ memberIds: [member.id] })
  })
})
