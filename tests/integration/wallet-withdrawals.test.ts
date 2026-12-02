import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder = {
  session: null as { user: { id: string; role: string; email: string; sid?: string } } | null,
}

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('@/models/members/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/models/members/actions')>()
  return { ...actual, getSessionHelper: vi.fn(async () => mockSessionHolder.session) }
})

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  DisbursementPurpose,
  DisbursementStatus,
  LedgerAccountType,
  LoanStatus,
  PaymentPeriodStatus,
  PenaltyCapType,
  TransactionCategory,
  TransactionType,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { postJournalEntry } from '@/lib/services/ledger.service'
import { applyWallet, getWalletBalance, getWalletSummary } from '@/lib/services/wallet.service'
import {
  approveWalletWithdrawal,
  cancelWalletWithdrawal,
  markWalletWithdrawalFailed,
  recordWalletWithdrawalPaid,
  rejectWalletWithdrawal,
  requestWalletWithdrawal,
} from '@/lib/services/withdrawal.service'
import { approveDisbursement, disbursePayment, requestDisbursement } from '@/lib/services/disbursement.service'
import { setSocietySetting } from '@/lib/services/society-settings.service'
import {
  approveWalletWithdrawalAction,
  cancelWalletWithdrawalAction,
  requestWalletWithdrawalAction,
} from '@/models/wallet/actions'
import { getMemberWalletPage, getWalletWithdrawalQueue } from '@/models/wallet/query'
import { createTransaction } from '@/models/transactions/actions'
import { listMoneyOutQueue } from '@/lib/services/money-out-queue.service'

const prefix = `p308_${Date.now()}`
const today = lagosToday()

describe('P3-08 — Wallet withdrawal flow (§2.11, A-15, A-19)', () => {
  let approver: StaffActor
  let payer: StaffActor
  let approverSessionId: string
  let n = 0

  const signInAs = (id: string, role: UserRole, sid?: string) => {
    mockSessionHolder.session = { user: { id, role, email: `${id}@x.test`, ...(sid ? { sid } : {}) } }
  }

  const newSession = async (userId: string, steppedUp: boolean) =>
    prisma.userSession.create({
      data: {
        userId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        idleExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
        mfaVerifiedAt: new Date(),
        stepUpAt: steppedUp ? new Date() : null,
      },
    })

  async function createStaff(tag: string): Promise<StaffActor> {
    const u = await prisma.user.create({
      data: { email: `${prefix}_${tag}@kairos.test`, name: `P308 ${tag}`, role: UserRole.ADMIN, isActive: true, mfaEnabled: true },
    })
    await prisma.adminPermissionGrant.create({
      data: { adminUserId: u.id, permission: AdminPermission.WALLET_WITHDRAWALS_REVIEW, grantedById: u.id },
    })
    return { id: u.id, role: UserRole.ADMIN, permissions: [AdminPermission.WALLET_WITHDRAWALS_REVIEW] } as unknown as StaffActor
  }

  async function createMember(tag: string, opts: { wallet?: number; verified?: boolean; account?: boolean } = {}) {
    const u = await prisma.user.create({
      data: { email: `${prefix}_${tag}@kairos.test`, name: `P308 ${tag}`, role: UserRole.USER, isActive: true },
    })
    let bankAccountId: string | null = null
    if (opts.account !== false) {
      const b = await prisma.bankAccount.create({
        data: {
          userId: u.id,
          bankName: 'GTBank',
          bankCode: '058',
          accountNumber: `0${String(Date.now()).slice(-6)}${String(++n).padStart(3, '0')}`,
          accountName: `P308 ${tag}`,
          isPrimary: true,
          isVerified: opts.verified !== false,
        },
      })
      bankAccountId = b.id
    }
    if (opts.wallet) await credit(u.id, opts.wallet)
    return { id: u.id, bankAccountId }
  }

  async function credit(memberId: string, amount: number) {
    await postJournalEntry(prisma, {
      sourceType: 'TEST_WALLET_TOPUP',
      sourceId: memberId,
      idempotencyKey: `${prefix}:topup:${memberId}:${++n}`,
      description: 'Seed wallet',
      effectiveDate: parseDateOnly(addDays(today, -30)),
      lines: [
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
        {
          accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY,
          memberId,
          accountRefType: 'WALLET',
          accountRefId: memberId,
          debit: 0,
          credit: amount,
        },
      ],
    })
  }

  async function createDueLoan(memberId: string, principal: number, daysAgo: number) {
    const loan = await prisma.loan.create({
      data: {
        userId: memberId,
        requestedAmount: 100000,
        approvedAmount: 100000,
        duration: 10,
        interestRate: 0,
        purpose: 'P308 test',
        status: LoanStatus.ACTIVE,
        disbursedAt: parseDateOnly(addDays(today, -40)),
        latePenaltyDailyPercent: 0.5,
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: 10,
      },
    })
    await prisma.loanInstalment.create({
      data: {
        loanId: loan.id,
        instalmentNumber: 1,
        dueDate: addDays(today, -daysAgo),
        principalDue: principal,
        interestDue: 0,
        status: PaymentPeriodStatus.PENDING,
      },
    })
    return loan
  }

  const request = (memberId: string, amount: number | string, bankAccountId?: string | null) =>
    prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, { memberId, amount, bankAccountId, idempotencyKey: `${prefix}:req:${++n}` }),
    )

  async function evidence(uploadedById: string) {
    return prisma.storedFile.create({
      data: {
        publicId: `${prefix}/evidence/${++n}`,
        secureUrl: `https://example.test/${prefix}/${n}.pdf`,
        purpose: 'receipts',
        resourceType: 'raw',
        format: 'pdf',
        contentType: 'application/pdf',
        sizeBytes: 1000,
        uploadedById,
      },
    })
  }

  async function expectJournalMatchesWallet(memberId: string) {
    const lines = await prisma.journalLine.findMany({
      where: { memberId, accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY },
    })
    const fromJournal = lines.reduce((s, l) => s + Number(l.credit) - Number(l.debit), 0)
    const summary = await getWalletSummary(memberId)
    expect(summary.totalBalance.toNumber()).toBeCloseTo(fromJournal, 2)
    const holds = await prisma.walletWithdrawal.aggregate({
      where: { memberId, status: { in: [WalletWithdrawalStatus.REQUESTED, WalletWithdrawalStatus.APPROVED] } },
      _sum: { amount: true },
    })
    expect(summary.availableBalance.toNumber()).toBeCloseTo(fromJournal - Number(holds._sum.amount ?? 0), 2)
    expect(summary.availableBalance.toNumber()).toBeGreaterThanOrEqual(0)
  }

  beforeAll(async () => {
    approver = await createStaff('approver')
    payer = await createStaff('payer')
    approverSessionId = (await newSession(approver.id, true)).id
    await setSocietySetting('minWalletWithdrawal', 1000)
  })

  afterAll(async () => {
    mockSessionHolder.session = null
    await prisma.$disconnect()
  })

  it('refuses below-minimum, over-balance, unverified-account and no-account requests', async () => {
    const m = await createMember('limits', { wallet: 20000 })
    await expect(request(m.id, 999.99)).rejects.toMatchObject({ code: 'BELOW_MINIMUM_WITHDRAWAL' })
    await expect(request(m.id, 20000.01)).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' })
    await expect(request(m.id, '100.123')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(request(m.id, 0)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    const unverified = await createMember('unverified', { wallet: 20000, verified: false })
    await expect(request(unverified.id, 5000)).rejects.toMatchObject({ code: 'NO_VERIFIED_BANK_ACCOUNT' })
    await expect(request(unverified.id, 5000, unverified.bankAccountId)).rejects.toMatchObject({
      code: 'BANK_ACCOUNT_NOT_VERIFIED',
    })
    const noAccount = await createMember('noaccount', { wallet: 20000, account: false })
    await expect(request(noAccount.id, 5000)).rejects.toMatchObject({ code: 'NO_VERIFIED_BANK_ACCOUNT' })

    // Someone else's account is never accepted
    await expect(request(noAccount.id, 5000, m.bankAccountId)).rejects.toMatchObject({ code: 'NO_VERIFIED_BANK_ACCOUNT' })

    const inactive = await createMember('inactive', { wallet: 20000 })
    await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } })
    await expect(request(inactive.id, 5000)).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' })

    // Exactly the minimum and exactly the balance are fine
    await request(m.id, 1000)
    await request(m.id, 19000)
    const s = await getWalletSummary(m.id)
    expect(s.availableBalance.toFixed(2)).toBe('0.00')
    expect(s.heldBalance.toFixed(2)).toBe('20000.00')
  })

  it('a request holds the amount immediately and cannot be withdrawn or auto-applied twice', async () => {
    const m = await createMember('hold', { wallet: 50000 })
    const w = await request(m.id, 30000)
    expect(w.status).toBe(WalletWithdrawalStatus.REQUESTED)
    const s = await getWalletSummary(m.id)
    expect(s.totalBalance.toFixed(2)).toBe('50000.00')
    expect(s.heldBalance.toFixed(2)).toBe('30000.00')
    expect(s.availableBalance.toFixed(2)).toBe('20000.00')
    await expect(request(m.id, 20000.01)).rejects.toMatchObject({ code: 'INSUFFICIENT_WALLET_BALANCE' })

    // Idempotent replay returns the same request; a reused key with a different amount is refused
    const again = await prisma.$transaction((tx) =>
      requestWalletWithdrawal(tx, { memberId: m.id, amount: 30000, idempotencyKey: w.idempotencyKey }),
    )
    expect(again.id).toBe(w.id)
    await expect(
      prisma.$transaction((tx) =>
        requestWalletWithdrawal(tx, { memberId: m.id, amount: 1000, idempotencyKey: w.idempotencyKey }),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })

    // A loan instalment falling due today: automatic application may only use the 20,000 available
    await createDueLoan(m.id, 25000, 0)
    const applied = await applyWallet({ memberId: m.id, mode: 'AUTO', asOf: today })
    expect(applied.appliedAmount.toFixed(2)).toBe('20000.00')
    const after = await getWalletSummary(m.id)
    expect(after.availableBalance.toFixed(2)).toBe('0.00')
    expect(after.heldBalance.toFixed(2)).toBe('30000.00')
    await expectJournalMatchesWallet(m.id)
  })

  it('concurrent requests and automatic application never spend the same money twice', async () => {
    const m = await createMember('race', { wallet: 50000 })
    await createDueLoan(m.id, 40000, 0)
    const results = await Promise.allSettled([
      request(m.id, 30000),
      request(m.id, 30000),
      applyWallet({ memberId: m.id, mode: 'AUTO', asOf: today }),
    ])
    const ok = results.filter((r) => r.status === 'fulfilled')
    expect(ok.length).toBeGreaterThanOrEqual(1)
    for (const r of results) {
      if (r.status === 'rejected') expect((r.reason as { code?: string }).code).toMatch(/INSUFFICIENT_WALLET_BALANCE|OVERDUE/)
    }
    const s = await getWalletSummary(m.id)
    expect(s.availableBalance.toNumber()).toBeGreaterThanOrEqual(0)
    expect(s.heldBalance.toNumber() + (50000 - s.totalBalance.toNumber())).toBeLessThanOrEqual(50000)
    await expectJournalMatchesWallet(m.id)
  })

  it('applies the wallet to overdue obligations first and refuses while anything is still overdue', async () => {
    // Enough money: the overdue instalment is paid from the wallet, then the request goes through
    const rich = await createMember('overdue_rich', { wallet: 50000 })
    await createDueLoan(rich.id, 10000, 3)
    const w = await request(rich.id, 30000)
    expect(w.status).toBe(WalletWithdrawalStatus.REQUESTED)
    const s = await getWalletSummary(rich.id)
    expect(s.totalBalance.toFixed(2)).toBe('40000.00')
    expect(s.availableBalance.toFixed(2)).toBe('10000.00')

    // Not enough: still overdue after automatic application → refused
    const poor = await createMember('overdue_poor', { wallet: 5000 })
    await createDueLoan(poor.id, 10000, 3)
    await expect(request(poor.id, 2000)).rejects.toMatchObject({ code: 'OVERDUE_OBLIGATIONS' })

    // Through the action, the automatic payment stands even though the request is refused
    const sess = await newSession(poor.id, true)
    signInAs(poor.id, UserRole.USER, sess.id)
    const res = await requestWalletWithdrawalAction({ amount: 2000, idempotencyKey: `${prefix}-poor-1` })
    expect(res.success).toBe(false)
    expect(res.code).toBe('OVERDUE_OBLIGATIONS')
    expect((await getWalletBalance(poor.id)).toFixed(2)).toBe('0.00')
  })

  it('requires step-up for the member request and staff approval', async () => {
    const m = await createMember('stepup', { wallet: 10000 })
    const plain = await newSession(m.id, false)
    signInAs(m.id, UserRole.USER, plain.id)
    const refused = await requestWalletWithdrawalAction({ amount: 5000, idempotencyKey: `${prefix}-su-1` })
    expect(refused.code).toBe('STEP_UP_REQUIRED')
    expect(await prisma.walletWithdrawal.count({ where: { memberId: m.id } })).toBe(0)

    const stepped = await newSession(m.id, true)
    signInAs(m.id, UserRole.USER, stepped.id)
    const ok = await requestWalletWithdrawalAction({ amount: 5000, idempotencyKey: `${prefix}-su-1` })
    expect(ok.success).toBe(true)
    // the same browser key replays instead of holding twice
    const replay = await requestWalletWithdrawalAction({ amount: 5000, idempotencyKey: `${prefix}-su-1` })
    expect(replay.success).toBe(true)
    expect((await getWalletSummary(m.id)).heldBalance.toFixed(2)).toBe('5000.00')

    const page = await getMemberWalletPage(m.id)
    expect(page.success).toBe(true)
    expect(page.data?.history.rows[0].accountNumber).toBeNull()
    expect(page.data?.history.rows[0].accountNumberMasked).toMatch(/\*/)

    // A member cannot load the admin queue or approve
    const q = await getWalletWithdrawalQueue('open')
    expect(q.success).toBe(false)
    const id = ok.data!.id
    expect((await approveWalletWithdrawalAction(id)).success).toBe(false)

    const staffPlain = await newSession(approver.id, false)
    signInAs(approver.id, UserRole.ADMIN, staffPlain.id)
    expect((await approveWalletWithdrawalAction(id)).code).toBe('STEP_UP_REQUIRED')
    signInAs(approver.id, UserRole.ADMIN, approverSessionId)
    expect((await approveWalletWithdrawalAction(id)).success).toBe(true)

    // Once approved, the member can no longer cancel
    signInAs(m.id, UserRole.USER, stepped.id)
    const cancel = await cancelWalletWithdrawalAction(id)
    expect(cancel.code).toBe('STALE_STATE')
  })

  it('approve → pay posts exactly once under dual control, needs evidence, and pays the snapshot account', async () => {
    const m = await createMember('pay', { wallet: 40000 })
    const original = await prisma.bankAccount.findUniqueOrThrow({ where: { id: m.bankAccountId! } })
    const w = await request(m.id, 25000)
    expect(w.accountNumber).toBe(original.accountNumber)

    // The member later changes bank details: the payout account stays the snapshot
    await prisma.bankAccount.update({ where: { id: original.id }, data: { accountNumber: `9${original.accountNumber.slice(1)}`, accountName: 'CHANGED' } })

    const { withdrawal: approved } = await prisma.$transaction((tx) =>
      approveWalletWithdrawal(tx, { withdrawalId: w.id, actor: approver }),
    )
    expect(approved.status).toBe(WalletWithdrawalStatus.APPROVED)
    const disb = await prisma.disbursement.findUniqueOrThrow({ where: { id: approved.disbursementId! } })
    expect(disb.purpose).toBe(DisbursementPurpose.WALLET_WITHDRAWAL)
    expect(disb.status).toBe(DisbursementStatus.APPROVED)
    expect((await getWalletSummary(m.id)).availableBalance.toFixed(2)).toBe('15000.00')

    // The generic disbursement flow refuses wallet withdrawals
    await expect(
      disbursePayment({ disbursementId: disb.id, disbursedById: payer.id, bankReference: 'X', valueDate: today }),
    ).rejects.toMatchObject({ code: 'USE_WALLET_WITHDRAWAL_FLOW' })

    const ev = await evidence(payer.id)
    const base = { withdrawalId: w.id, valueDate: today, bankReference: `TRF-${prefix}`, evidenceFileId: ev.id }

    // Same staff member who approved cannot pay while another eligible staff member exists
    const approverEv = await evidence(approver.id)
    await expect(
      prisma.$transaction((tx) =>
        recordWalletWithdrawalPaid(tx, { ...base, evidenceFileId: approverEv.id, actor: approver }),
      ),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })
    await expect(
      prisma.$transaction((tx) => recordWalletWithdrawalPaid(tx, { ...base, evidenceFileId: '', actor: payer })),
    ).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
    await expect(
      prisma.$transaction((tx) => recordWalletWithdrawalPaid(tx, { ...base, bankReference: ' ', actor: payer })),
    ).rejects.toMatchObject({ code: 'BANK_REFERENCE_REQUIRED' })
    await expect(
      prisma.$transaction((tx) =>
        recordWalletWithdrawalPaid(tx, { ...base, valueDate: formatDateOnly(addDays(today, 1)), actor: payer }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_VALUE_DATE' })
    // Evidence uploaded by someone else is not accepted
    await expect(
      prisma.$transaction((tx) => recordWalletWithdrawalPaid(tx, { ...base, evidenceFileId: approverEv.id, actor: payer })),
    ).rejects.toMatchObject({ code: 'EVIDENCE_INVALID' })

    const paid = await prisma.$transaction((tx) => recordWalletWithdrawalPaid(tx, { ...base, actor: payer }))
    expect(paid.isReplay).toBe(false)
    expect(paid.singleOperator).toBe(false)
    expect(paid.withdrawal.status).toBe(WalletWithdrawalStatus.PAID)
    expect(paid.withdrawal.accountNumber).toBe(original.accountNumber)

    const replay = await prisma.$transaction((tx) => recordWalletWithdrawalPaid(tx, { ...base, actor: payer }))
    expect(replay.isReplay).toBe(true)

    const entries = await prisma.journalEntry.findMany({
      where: { sourceType: 'WALLET_WITHDRAWAL', sourceId: w.id },
      include: { lines: true },
    })
    expect(entries).toHaveLength(1)
    const lines = entries[0].lines
    expect(lines.find((l) => l.accountType === LedgerAccountType.MEMBER_WALLET_LIABILITY)?.debit.toFixed(2)).toBe('25000.00')
    expect(lines.find((l) => l.accountType === LedgerAccountType.COOPERATIVE_CASH)?.credit.toFixed(2)).toBe('25000.00')

    const s = await getWalletSummary(m.id)
    expect(s.totalBalance.toFixed(2)).toBe('15000.00')
    expect(s.heldBalance.toFixed(2)).toBe('0.00')
    expect(s.availableBalance.toFixed(2)).toBe('15000.00')
    await expectJournalMatchesWallet(m.id)

    const d = await prisma.disbursement.findUniqueOrThrow({ where: { id: disb.id } })
    expect(d.status).toBe(DisbursementStatus.PAID)
    expect(d.journalEntryId).toBe(entries[0].id)
    const file = await prisma.storedFile.findUniqueOrThrow({ where: { id: ev.id } })
    expect(file.ownerUserId).toBe(m.id)

    const audit = await prisma.auditEvent.findFirst({ where: { entityId: w.id, action: 'WALLET.WITHDRAWAL_PAID' } })
    expect(audit?.actorId).toBe(payer.id)
    expect(JSON.stringify(audit?.metadata)).not.toContain(original.accountNumber)

    // Nothing more can happen to a paid withdrawal here
    await expect(
      prisma.$transaction((tx) => rejectWalletWithdrawal(tx, { withdrawalId: w.id, actor: approver, reason: 'too late now' })),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })

    // P4-02: the member hears about each step once (the replay added nothing); account numbers are masked.
    const memberNotes = await prisma.notification.findMany({
      where: { recipientId: m.id, dedupeKey: { startsWith: `wallet-withdrawal:${w.id}:` } },
    })
    const byKey = (k: string) => memberNotes.filter((n) => n.dedupeKey === `wallet-withdrawal:${w.id}:${k}`)
    expect(byKey('requested').map((n) => n.channel)).toEqual(['IN_APP'])
    expect(byKey('approved').map((n) => n.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    expect(byKey('paid').map((n) => n.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    expect(byKey('paid')[0].body).toContain(`TRF-${prefix}`)
    expect(memberNotes.every((n) => !n.body.includes(original.accountNumber))).toBe(true)
    expect(memberNotes.every((n) => n.linkPath === `/dashboard/${m.id}/wallet`)).toBe(true)
    // Staff reviewers got the new request (in-app); the member never gets the staff copy.
    const staffNote = await prisma.notification.findFirst({
      where: { recipientId: approver.id, dedupeKey: `wallet-withdrawal:${w.id}:requested` },
    })
    expect(staffNote?.linkPath).toBe('/admin/wallet-withdrawals')
  })

  it('reject, cancel and failure release the hold without touching the journal', async () => {
    const m = await createMember('release', { wallet: 30000 })
    const journalBefore = await prisma.journalLine.count({ where: { memberId: m.id } })

    const a = await request(m.id, 10000)
    await expect(
      prisma.$transaction((tx) => rejectWalletWithdrawal(tx, { withdrawalId: a.id, actor: approver, reason: '' })),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const rejected = await prisma.$transaction((tx) =>
      rejectWalletWithdrawal(tx, { withdrawalId: a.id, actor: approver, reason: 'Account name does not match' }),
    )
    expect(rejected.status).toBe(WalletWithdrawalStatus.REJECTED)
    expect(rejected.rejectedById).toBe(approver.id)

    const b = await request(m.id, 10000)
    const cancelled = await prisma.$transaction((tx) => cancelWalletWithdrawal(tx, { withdrawalId: b.id, memberId: m.id }))
    expect(cancelled.status).toBe(WalletWithdrawalStatus.CANCELLED)
    // another member cannot cancel it
    const other = await createMember('release_other')
    const c = await request(m.id, 10000)
    await expect(
      prisma.$transaction((tx) => cancelWalletWithdrawal(tx, { withdrawalId: c.id, memberId: other.id })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })

    // approved then failed; approved then rejected
    await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId: c.id, actor: approver }))
    await expect(
      prisma.$transaction((tx) => markWalletWithdrawalFailed(tx, { withdrawalId: a.id, actor: payer, reason: 'Returned by bank' })),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })
    const failed = await prisma.$transaction((tx) =>
      markWalletWithdrawalFailed(tx, { withdrawalId: c.id, actor: payer, reason: 'Returned by bank' }),
    )
    expect(failed.status).toBe(WalletWithdrawalStatus.FAILED)
    expect((await prisma.disbursement.findUniqueOrThrow({ where: { id: failed.disbursementId! } })).status).toBe(
      DisbursementStatus.FAILED,
    )

    const d = await request(m.id, 10000)
    await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId: d.id, actor: approver }))
    const rejectedApproved = await prisma.$transaction((tx) =>
      rejectWalletWithdrawal(tx, { withdrawalId: d.id, actor: payer, reason: 'Member asked us to stop it' }),
    )
    expect((await prisma.disbursement.findUniqueOrThrow({ where: { id: rejectedApproved.disbursementId! } })).status).toBe(
      DisbursementStatus.CANCELLED,
    )

    const s = await getWalletSummary(m.id)
    expect(s.heldBalance.toFixed(2)).toBe('0.00')
    expect(s.availableBalance.toFixed(2)).toBe('30000.00')
    expect(await prisma.journalLine.count({ where: { memberId: m.id } })).toBe(journalBefore)
    await expectJournalMatchesWallet(m.id)
  })

  it('refuses approval when the member has fallen overdue since the request', async () => {
    const m = await createMember('late_after', { wallet: 20000 })
    const w = await request(m.id, 20000)
    await createDueLoan(m.id, 5000, 2)
    await expect(
      prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId: w.id, actor: approver })),
    ).rejects.toMatchObject({ code: 'OVERDUE_OBLIGATIONS' })
  })

  it('admin queue shows open requests with member checks and the full account only once approved', async () => {
    const m = await createMember('queue', { wallet: 8000 })
    const w = await request(m.id, 3000)
    signInAs(approver.id, UserRole.ADMIN, approverSessionId)
    const q = await getWalletWithdrawalQueue('requested', 1)
    expect(q.success).toBe(true)
    // oldest first and paginated: walk the pages until our row turns up
    let row = q.data!.rows.find((r) => r.id === w.id)
    for (let p = 2; !row && p <= Math.ceil(q.data!.total / q.data!.pageSize); p++) {
      row = (await getWalletWithdrawalQueue('requested', p)).data!.rows.find((r) => r.id === w.id)
    }
    expect(row).toBeDefined()
    expect(row!.accountNumber).toBeNull()
    expect(row!.memberCheck?.availableBalance).toBe(5000)
    expect(row!.memberCheck?.overdueCount).toBe(0)
  })

  it('flags open requests older than the ageing-alert setting (OQ-26) and nothing else changes', async () => {
    const m = await createMember('ageing', { wallet: 10000 })
    const old = await request(m.id, 2000)
    const fresh = await request(m.id, 2000)
    await prisma.walletWithdrawal.update({
      where: { id: old.id },
      data: { requestedAt: new Date(Date.now() - 49 * 3_600_000) },
    })
    signInAs(approver.id, UserRole.ADMIN, approverSessionId)
    const findRow = async (id: string) => {
      const first = await getWalletWithdrawalQueue('open', 1)
      expect(first.success).toBe(true)
      let row = first.data!.rows.find((r) => r.id === id)
      for (let p = 2; !row && p <= Math.ceil(first.data!.total / first.data!.pageSize); p++) {
        row = (await getWalletWithdrawalQueue('open', p)).data!.rows.find((r) => r.id === id)
      }
      return { row, data: first.data! }
    }
    const { row: oldRow, data } = await findRow(old.id)
    expect(data.ageingAlertHours).toBe(48)
    expect(data.ageingCount).toBeGreaterThanOrEqual(1)
    expect(oldRow?.isAgeing).toBe(true)
    expect((await findRow(fresh.id)).row?.isAgeing).toBe(false)
    // an alert only: the old request is still open and still holds its amount
    expect((await prisma.walletWithdrawal.findUniqueOrThrow({ where: { id: old.id } })).status).toBe(
      WalletWithdrawalStatus.REQUESTED,
    )
    expect((await getWalletSummary(m.id)).heldBalance.toFixed(2)).toBe('4000.00')
  })

  it('the P3-07 payouts overview lists wallet withdrawals with the snapshot account and a link to the queue', async () => {
    const m = await createMember('overview', { wallet: 9000 })
    const w = await request(m.id, 4000)
    const snapshotNumber = w.accountNumber
    await prisma.bankAccount.update({
      where: { id: m.bankAccountId! },
      data: { accountNumber: `8${snapshotNumber.slice(1)}` },
    })

    const before = (await listMoneyOutQueue(approver)) as unknown as { items: { key: string; actionHref: string | null; stage: string; account: { accountNumber: string } | null }[] }
    const requested = before.items.find((i) => i.key === `wallet-withdrawal:${w.id}`)
    expect(requested?.stage).toBe('REQUESTED')
    expect(requested?.actionHref).toBe('/admin/wallet-withdrawals?filter=requested')
    expect(requested?.account?.accountNumber).toBe(snapshotNumber)

    const { withdrawal } = await prisma.$transaction((tx) => approveWalletWithdrawal(tx, { withdrawalId: w.id, actor: approver }))
    const after = (await listMoneyOutQueue(approver)) as unknown as typeof before
    expect(after.items.find((i) => i.key === `wallet-withdrawal:${w.id}`)).toBeUndefined()
    const approved = after.items.find((i) => i.key === `disbursement:${withdrawal.disbursementId}`)
    expect(approved?.stage).toBe('APPROVED')
    expect(approved?.actionHref).toBe('/admin/wallet-withdrawals?filter=approved')
    expect(approved?.account?.accountNumber).toBe(snapshotNumber)
  })

  it('the legacy transaction and generic disbursement paths cannot create wallet withdrawals', async () => {
    const m = await createMember('legacy', { wallet: 5000 })
    signInAs(m.id, UserRole.USER)
    const res = await createTransaction({
      userId: m.id,
      amount: 2000,
      category: TransactionCategory.WALLET_WITHDRAWAL,
      type: TransactionType.WITHDRAWAL,
    } as Parameters<typeof createTransaction>[0])
    expect(res.success).toBe(false)
    expect((res as { code?: string }).code).toBe('LEGACY_WALLET_WITHDRAWAL_DISABLED')

    await expect(
      requestDisbursement({
        recipientUserId: m.id,
        purpose: DisbursementPurpose.WALLET_WITHDRAWAL,
        amount: 2000,
        bankAccountId: m.bankAccountId!,
        requestedById: approver.id,
      }),
    ).rejects.toMatchObject({ code: 'USE_WALLET_WITHDRAWAL_FLOW' })
    void approveDisbursement
  })
})
