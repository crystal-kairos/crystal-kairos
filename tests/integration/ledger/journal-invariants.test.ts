/**
 * P5-01 ledger invariants (guide P5-01): every posted journal event balances, a key never posts
 * twice, a receipt submitted is not money confirmed, every confirmed payment has exactly one
 * journal entry and every reversal links to (and exactly inverts) its original.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

import { prisma } from '@/lib/prisma'
import { AllocationStatus, LedgerAccountType, PaymentStatus, PaymentSubmissionStatus, SavingsStatus } from '@/generated/prisma/enums'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { assertBalanced, postJournalEntry, reverseJournalEntry } from '@/lib/services/ledger.service'
import { confirmPaymentSubmission } from '@/lib/services/payments.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { getWalletBalance } from '@/lib/services/wallet.service'
import { submitSavingsDeposit, subscribeToSavingsPlan } from '@/lib/services/savings.service'
import { checkJournalEntriesBalance, checkPayments } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import {
  createMember,
  createSavingsProduct,
  depositToSavings,
  ensureOwner,
  newFixture,
  OWNER_ID,
  ownerActor,
  storedFile,
  topUpWallet,
} from '../../support/builders'
import { expectInvariantsHold, financialFingerprint } from '../../support/invariants'

const fx = newFixture('ledger')
let productId: string

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  productId = await createSavingsProduct(fx)
})

afterAll(async () => {
  await expectInvariantsHold({ memberIds: fx.memberIds })
  await prisma.$disconnect()
})

describe('P5-01 ledger invariants', { timeout: 60_000 }, () => {
  it('refuses unbalanced, one-line, two-sided and negative lines before anything is written', () => {
    const line = (debit: number, credit: number) => ({ accountType: LedgerAccountType.COOPERATIVE_CASH, debit, credit })
    expect(() => assertBalanced([line(100, 0), line(0, 99.99)])).toThrow(/Debits must equal credits/)
    expect(() => assertBalanced([line(100, 0)])).toThrow(/at least two lines/)
    expect(() => assertBalanced([line(100, 100), line(0, 0)])).toThrow(/either debit or credit/)
    expect(() => assertBalanced([line(-5, 0), line(0, -5)])).toThrow(/negative/)
    expect(() => assertBalanced([line(10.004, 0), line(0, 10)])).not.toThrow() // rounded to kobo
  })

  it('a receipt submitted is not money confirmed; confirming it posts exactly one balanced entry', async () => {
    const member = await createMember(fx, 'receipt')
    const plan = await subscribeToSavingsPlan({ memberId: member.id, productId, durationMonths: 12 })
    const { submission } = await submitSavingsDeposit({
      memberId: member.id,
      savingsId: plan.id,
      amount: 25000,
      paidOn: lagosToday(),
      receiptFileId: await storedFile(fx, member.id),
    })

    // Submitted only: no payment, no allocation, no journal line, no balance anywhere.
    expect(submission.status).toBe(PaymentSubmissionStatus.SUBMITTED)
    expect(await prisma.payment.count({ where: { memberId: member.id } })).toBe(0)
    expect(await prisma.journalLine.count({ where: { memberId: member.id } })).toBe(0)
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('0.00')
    const pending = await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })
    expect(pending.status).toBe(SavingsStatus.PENDING)
    expect(pending.currentBalance.toFixed(2)).toBe('0.00')

    const { payment } = await confirmPaymentSubmission({ submissionId: submission.id, confirmedById: OWNER_ID })
    const entries = await prisma.journalEntry.findMany({ where: { sourceId: payment.id }, include: { lines: true } })
    expect(entries).toHaveLength(1)
    const debit = entries[0].lines.reduce((s, l) => s + Number(l.debit), 0)
    const credit = entries[0].lines.reduce((s, l) => s + Number(l.credit), 0)
    expect(debit).toBe(25000)
    expect(credit).toBe(25000)
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })).currentBalance.toFixed(2)).toBe('25000.00')

    // Replaying the confirmation returns the same payment and posts nothing.
    const before = await financialFingerprint([member.id])
    const replay = await confirmPaymentSubmission({ submissionId: submission.id, confirmedById: OWNER_ID })
    expect(replay.payment.id).toBe(payment.id)
    expect(await financialFingerprint([member.id])).toEqual(before)
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('the same idempotency key never posts twice, even concurrently', async () => {
    const member = await createMember(fx, 'idem')
    const key = `${fx.prefix}-idem-${member.id}`
    const post = () =>
      prisma.$transaction((tx) =>
        postJournalEntry(tx, {
          sourceType: 'TEST',
          sourceId: member.id,
          idempotencyKey: key,
          description: 'P5-01 idempotency',
          effectiveDate: parseDateOnly(lagosToday()),
          lines: [
            { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 700, credit: 0 },
            { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, debit: 0, credit: 700, memberId: member.id, accountRefType: 'WALLET', accountRefId: member.id },
          ],
        }),
      )
    const results = await Promise.allSettled([post(), post(), post()])
    // Winners return the one entry; a loser of the unique-key race fails rather than double-posting.
    const ids = new Set(results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id))
    expect(ids.size).toBe(1)
    expect((await post()).id).toBe([...ids][0])
    expect(await prisma.journalEntry.count({ where: { idempotencyKey: key } })).toBe(1)
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('700.00')
  })

  it('a reversal links to its original, inverts it exactly, and cannot be repeated or reversed', async () => {
    const member = await createMember(fx, 'jrev')
    const original = await prisma.$transaction((tx) =>
      postJournalEntry(tx, {
        sourceType: 'TEST',
        sourceId: member.id,
        idempotencyKey: `${fx.prefix}-orig-${member.id}`,
        description: 'P5-01 original',
        effectiveDate: parseDateOnly(lagosToday()),
        lines: [
          { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 1250.5, credit: 0 },
          { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, debit: 0, credit: 1250.5, memberId: member.id, accountRefType: 'WALLET', accountRefId: member.id },
        ],
      }),
    )
    const reverse = (key: string, id = original.id) =>
      prisma.$transaction((tx) => reverseJournalEntry(tx, { originalJournalEntryId: id, idempotencyKey: key, reason: 'P5-01 test reversal' }))
    const reversal = await reverse(`${fx.prefix}-rev-${member.id}`)
    expect(reversal.reversalOfId).toBe(original.id)
    // Replay with the same key returns the same reversal; a second, different reversal is refused.
    expect((await reverse(`${fx.prefix}-rev-${member.id}`)).id).toBe(reversal.id)
    await expect(reverse(`${fx.prefix}-rev2-${member.id}`)).rejects.toMatchObject({ code: 'ALREADY_REVERSED' })
    await expect(reverse(`${fx.prefix}-revrev-${member.id}`, reversal.id)).rejects.toMatchObject({ code: 'ALREADY_REVERSED' })
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('0.00')
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('a reversed payment keeps one journal entry plus exactly one reversal, and no ACTIVE allocation', async () => {
    const member = await createMember(fx, 'prev')
    const plan = await subscribeToSavingsPlan({ memberId: member.id, productId, durationMonths: 12 })
    await depositToSavings(fx, { memberId: member.id, savingsId: plan.id, amount: 10000 })
    const second = await depositToSavings(fx, { memberId: member.id, savingsId: plan.id, amount: 4000 })
    const top = await topUpWallet(fx, member.id, 3000)
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('3000.00')

    for (const p of [second, top]) {
      const res = await reversePayment({ paymentId: p.id, reason: 'Bank recalled the transfer', actor: ownerActor() })
      expect(res.isReplay).toBe(false)
      const before = await financialFingerprint([member.id])
      const replay = await reversePayment({ paymentId: p.id, reason: 'Bank recalled the transfer', actor: ownerActor() })
      expect(replay.isReplay).toBe(true)
      expect(await financialFingerprint([member.id])).toEqual(before)

      const payment = await prisma.payment.findUniqueOrThrow({ where: { id: p.id }, include: { allocations: true } })
      expect(payment.status).toBe(PaymentStatus.REVERSED)
      expect(payment.allocations.every((a) => a.status === AllocationStatus.REVERSED)).toBe(true)
      const entry = await prisma.journalEntry.findFirstOrThrow({ where: { sourceId: p.id, reversalOfId: null }, include: { reversedBy: true } })
      expect(entry.reversedBy).not.toBeNull()
      expect(await prisma.journalEntry.count({ where: { reversalOfId: entry.id } })).toBe(1)
    }
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('0.00')
    expect((await prisma.savings.findUniqueOrThrow({ where: { id: plan.id } })).currentBalance.toFixed(2)).toBe('10000.00')
    expect(await checkPayments(prisma, { memberIds: [member.id] })).toEqual([])
    expect(await checkJournalEntriesBalance(prisma, { memberIds: [member.id] })).toEqual([])
    await expectInvariantsHold({ memberIds: [member.id] })
  })

  it('the checks catch a broken ledger (guards the guard)', async () => {
    const member = await createMember(fx, 'broken')
    // An entry written around postJournalEntry, out of balance by ₦1.
    const bad = await prisma.journalEntry.create({
      data: {
        sourceType: 'TEST',
        sourceId: member.id,
        idempotencyKey: `${fx.prefix}-bad-${member.id}`,
        description: 'deliberately unbalanced',
        effectiveDate: parseDateOnly(lagosToday()),
        lines: {
          create: [
            { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 101, credit: 0 },
            { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, debit: 0, credit: 100, memberId: member.id },
          ],
        },
      },
    })
    const found = await checkJournalEntriesBalance(prisma, { memberIds: [member.id] })
    expect(found.map((v) => v.code)).toEqual(['JOURNAL_UNBALANCED'])
    // Remove the deliberate defect so the suite's final sweep stays meaningful.
    await prisma.journalLine.deleteMany({ where: { journalEntryId: bad.id } })
    await prisma.journalEntry.delete({ where: { id: bad.id } })
    fx.memberIds.splice(fx.memberIds.indexOf(member.id), 1)
  })
})
