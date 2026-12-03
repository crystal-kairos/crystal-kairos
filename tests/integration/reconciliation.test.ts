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
  BankReconciliationStatus,
  LedgerAccountType,
  LoanStatus,
  NotificationEventType,
  PaymentPeriodStatus,
  PaymentSource,
  PaymentSubmissionStatus,
  PenaltyCapType,
  UnidentifiedDepositStatus,
  UserRole,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { confirmPaymentSubmission, createPaymentSubmission } from '@/lib/services/payments.service'
import { getWalletBalance } from '@/lib/services/wallet.service'
import { reversePayment } from '@/lib/services/reversal.service'
import {
  assignUnidentifiedDeposit,
  buildReconciliationExportCsv,
  closeBankReconciliation,
  getAgeingUnmatchedDeposits,
  getBankReconciliationView,
  getLedgerCashBalance,
  matchUnidentifiedDeposit,
  openBankReconciliation,
  recordUnidentifiedDeposit,
  refundUnidentifiedDeposit,
  setReconciliationItemMatched,
  suggestMatchesForDeposit,
  updateBankReconciliation,
} from '@/lib/services/reconciliation.service'
import { setSocietySetting } from '@/lib/services/society-settings.service'
import { runUnidentifiedDepositAgeingJob } from '@/lib/jobs/unidentified-deposit-ageing.job'
import { AuditAction } from '@/lib/services/audit.service'
import * as reconciliationActions from '@/models/reconciliation/actions'
import * as reconciliationQueries from '@/models/reconciliation/query'

const { assignUnidentifiedDepositAction, recordUnidentifiedDepositAction, refundUnidentifiedDepositAction } =
  reconciliationActions
const { getUnidentifiedDepositsPage } = reconciliationQueries

const prefix = `p310_${Date.now()}`
const today = lagosToday()

describe('P3-10 — Unidentified deposits and bank reconciliation (D-20, A-20)', () => {
  let staff: StaffActor
  let staffSessionId: string
  let ownerId: string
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

  async function createStaff(tag: string, permissions: AdminPermission[]): Promise<StaffActor> {
    const u = await prisma.user.create({
      data: { email: `${prefix}_${tag}@kairos.test`, name: `P310 ${tag}`, role: UserRole.ADMIN, isActive: true, mfaEnabled: true },
    })
    for (const permission of permissions) {
      await prisma.adminPermissionGrant.create({ data: { adminUserId: u.id, permission, grantedById: u.id } })
    }
    return { id: u.id, role: UserRole.ADMIN, permissions } as unknown as StaffActor
  }

  async function createMember(tag: string) {
    return prisma.user.create({
      data: { email: `${prefix}_${tag}@kairos.test`, name: `P310 ${tag}`, role: UserRole.USER, isActive: true },
    })
  }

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

  const ref = () => `${prefix}-REF-${++n}`

  async function record(opts: { amount?: number; valueDate?: string; bankReference?: string; actor?: StaffActor } = {}) {
    const actor = opts.actor ?? staff
    const file = await evidence(actor.id)
    const res = await prisma.$transaction((tx) =>
      recordUnidentifiedDeposit(tx, {
        actor,
        amount: opts.amount ?? 25000,
        valueDate: opts.valueDate ?? addDays(today, -2).toISOString().slice(0, 10),
        bankReference: opts.bankReference ?? ref(),
        senderName: 'Unknown Sender',
        narration: 'TRF FROM UNKNOWN',
        evidenceFileId: file.id,
        reason: 'On bank statement, no receipt',
        idempotencyKey: `${prefix}:rec:${++n}`,
      }),
    )
    return res.deposit
  }

  async function cashLinesFor(sourceIds: string[]) {
    const lines = await prisma.journalLine.findMany({
      where: { accountType: LedgerAccountType.COOPERATIVE_CASH, journalEntry: { sourceId: { in: sourceIds } } },
    })
    return lines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0)
  }

  async function suspenseNet(depositId: string) {
    const lines = await prisma.journalLine.findMany({
      where: { accountType: LedgerAccountType.SUSPENSE_UNIDENTIFIED, accountRefId: depositId },
    })
    return lines.reduce((s, l) => s + Number(l.credit) - Number(l.debit), 0)
  }

  async function createDueLoan(memberId: string, principal: number, dueDaysAgo: number) {
    const loan = await prisma.loan.create({
      data: {
        userId: memberId,
        requestedAmount: principal,
        approvedAmount: principal,
        duration: 1,
        interestRate: 0,
        purpose: 'P310 test',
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
        dueDate: addDays(today, -dueDaysAgo),
        principalDue: principal,
        interestDue: 0,
        status: PaymentPeriodStatus.PENDING,
      },
    })
    return loan
  }

  beforeAll(async () => {
    staff = await createStaff('recon', [AdminPermission.RECONCILIATION_MANAGE])
    ownerId = (await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })).id
    staffSessionId = (await newSession(staff.id, true)).id
    await setSocietySetting('unidentifiedDepositAlertDays', 7)
  })

  afterAll(async () => {
    mockSessionHolder.session = null
    await prisma.$disconnect()
  })

  it('recording posts Dr cash / Cr suspense exactly once and refuses duplicates', async () => {
    const bankReference = ref()
    const file = await evidence(staff.id)
    const key = `${prefix}:idem:${++n}`
    const params = {
      actor: staff,
      amount: '12500.50',
      valueDate: addDays(today, -1).toISOString().slice(0, 10),
      bankReference,
      evidenceFileId: file.id,
      reason: 'Seen on statement',
      idempotencyKey: key,
    }
    const first = await prisma.$transaction((tx) => recordUnidentifiedDeposit(tx, params))
    expect(first.isReplay).toBe(false)
    expect(first.deposit.status).toBe(UnidentifiedDepositStatus.UNMATCHED)
    expect(first.deposit.depositNumber).toMatch(/^UDP-\d{6}$/)

    // replay with the same key returns the same record and posts nothing more
    const replay = await prisma.$transaction((tx) => recordUnidentifiedDeposit(tx, params))
    expect(replay.isReplay).toBe(true)
    expect(replay.deposit.id).toBe(first.deposit.id)

    const entries = await prisma.journalEntry.findMany({ where: { sourceId: first.deposit.id }, include: { lines: true } })
    expect(entries).toHaveLength(1)
    expect(entries[0].id).toBe(first.deposit.depositJournalEntryId)
    expect(await cashLinesFor([first.deposit.id])).toBeCloseTo(12500.5, 2)
    expect(await suspenseNet(first.deposit.id)).toBeCloseTo(12500.5, 2)

    // the same bank credit (reference ignoring case/punctuation, amount, date) cannot be recorded again
    await expect(
      record({ amount: 12500.5, valueDate: params.valueDate, bankReference: ` ${bankReference.toLowerCase()} ` }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_DEPOSIT' })

    // evidence must be the actor's own, unattached upload
    await expect(
      prisma.$transaction((tx) =>
        recordUnidentifiedDeposit(tx, { ...params, bankReference: ref(), idempotencyKey: `${prefix}:idem:${++n}` }),
      ),
    ).rejects.toMatchObject({ code: 'EVIDENCE_INVALID' })

    // validation
    await expect(record({ amount: 0 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(record({ valueDate: addDays(today, 1).toISOString().slice(0, 10) })).rejects.toMatchObject({
      code: 'INVALID_DATE',
    })
  })

  it('refuses to record money already confirmed as a receipt, and refuses a receipt for money already in suspense', async () => {
    const member = await createMember('dupe')
    const reference = ref()
    const paidOn = addDays(today, -3).toISOString().slice(0, 10)
    const { submission } = await createPaymentSubmission({
      memberId: member.id,
      claimedAmount: 8000,
      paidOn,
      bankReference: reference,
      purpose: 'WALLET_TOPUP',
      targets: [],
    })
    await confirmPaymentSubmission({ submissionId: submission.id, confirmedById: staff.id })
    await expect(record({ amount: 8000, valueDate: paidOn, bankReference: reference })).rejects.toMatchObject({
      code: 'DUPLICATE_PAYMENT',
    })

    // The other way round: a deposit first, then a receipt for the same credit is confirmed in the queue
    const reference2 = ref()
    const deposit = await record({ amount: 9000, valueDate: paidOn, bankReference: reference2 })
    const { submission: second } = await createPaymentSubmission({
      memberId: member.id,
      claimedAmount: 9000,
      paidOn,
      bankReference: reference2,
      purpose: 'WALLET_TOPUP',
      targets: [],
    })
    await expect(confirmPaymentSubmission({ submissionId: second.id, confirmedById: staff.id })).rejects.toMatchObject({
      code: 'MATCHES_UNIDENTIFIED_DEPOSIT',
    })
    expect((await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: second.id } })).status).toBe(
      PaymentSubmissionStatus.SUBMITTED,
    )
    // and the suggestion list offers exactly that receipt for the deposit
    const suggestions = await suggestMatchesForDeposit(prisma, deposit.id)
    expect(suggestions[0]).toMatchObject({ submissionId: second.id, sameReference: true, sameAmount: true })
  })

  it('assigning to a wallet creates a SUSPENSE_MATCH payment on the deposit value date without touching cash again', async () => {
    const member = await createMember('wallet')
    const valueDate = addDays(today, -10).toISOString().slice(0, 10)
    const deposit = await record({ amount: 15000, valueDate })

    const res = await prisma.$transaction((tx) =>
      assignUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, memberId: member.id, reason: 'Member called with proof' }),
    )
    expect(res.deposit.status).toBe(UnidentifiedDepositStatus.ASSIGNED)
    expect(res.deposit.memberId).toBe(member.id)
    expect(res.payment.source).toBe(PaymentSource.SUSPENSE_MATCH)
    expect(formatDateOnly(res.payment.valueDate)).toBe(valueDate)
    expect(res.payment.totalConfirmedAmount.toFixed(2)).toBe('15000.00')

    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('15000.00')
    expect(await cashLinesFor([deposit.id, res.payment.id])).toBeCloseTo(15000, 2)
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)
    const paymentEntry = await prisma.journalEntry.findFirstOrThrow({
      where: { sourceType: 'PAYMENT', sourceId: res.payment.id },
      include: { lines: true },
    })
    expect(formatDateOnly(paymentEntry.effectiveDate)).toBe(valueDate)
    expect(paymentEntry.lines.some((l) => l.accountType === LedgerAccountType.COOPERATIVE_CASH)).toBe(false)

    // the synthetic receipt is confirmed and carries the deposit's reference
    const sub = await prisma.paymentSubmission.findFirstOrThrow({ where: { payment: { id: res.payment.id } } })
    expect(sub.status).toBe(PaymentSubmissionStatus.CONFIRMED)
    expect(sub.bankReference).toBe(deposit.bankReference)

    // a deposit leaves suspense only once
    await expect(
      prisma.$transaction((tx) =>
        assignUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, memberId: member.id, reason: 'again please' }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })
    const file = await evidence(staff.id)
    await expect(
      prisma.$transaction((tx) =>
        refundUnidentifiedDeposit(tx, {
          actor: staff,
          depositId: deposit.id,
          recipientName: 'X',
          bankName: 'GTBank',
          accountNumber: '0123456789',
          bankReference: 'R1',
          valueDate: today,
          evidenceFileId: file.id,
          reason: 'refund it',
        }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })

    const audit = await prisma.auditEvent.findFirst({ where: { entityId: deposit.id, action: 'RECONCILIATION.DEPOSIT_ASSIGNED' } })
    expect(audit?.actorId).toBe(staff.id)
    expect(audit?.affectedUserId).toBe(member.id)
  })

  it('reversing a deposit-funded payment puts the money back in suspense and reopens the deposit (P3-09 cascade)', async () => {
    const member = await createMember('reverse')
    const other = await createMember('reverse2')
    const deposit = await record({ amount: 12000 })
    const res = await prisma.$transaction((tx) =>
      assignUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, memberId: member.id, reason: 'Wrong member, as it turned out' }),
    )
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)

    await reversePayment({ paymentId: res.payment.id, reason: 'Assigned to the wrong member', actor: { id: ownerId, role: 'OWNER' } })

    const reopened = await prisma.unidentifiedDeposit.findUniqueOrThrow({ where: { id: deposit.id } })
    expect(reopened.status).toBe(UnidentifiedDepositStatus.UNMATCHED)
    expect(reopened.paymentId).toBeNull()
    expect(reopened.memberId).toBeNull()
    expect(await suspenseNet(deposit.id)).toBeCloseTo(12000, 2)
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('0.00')
    // cash is still counted once: deposit + payment + its reversal
    const reversal = await prisma.journalEntry.findMany({ where: { sourceId: res.payment.id } })
    expect(await cashLinesFor([deposit.id, res.payment.id, ...reversal.map((j) => j.id)])).toBeCloseTo(12000, 2)
    expect(
      await prisma.auditEvent.count({ where: { entityId: deposit.id, action: 'RECONCILIATION.DEPOSIT_RETURNED_TO_SUSPENSE' } }),
    ).toBe(1)

    // it can now go to the right member
    const again = await prisma.$transaction((tx) =>
      assignUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, memberId: other.id, reason: 'Right member this time' }),
    )
    expect(again.deposit.status).toBe(UnidentifiedDepositStatus.ASSIGNED)
    expect((await getWalletBalance(other.id)).toFixed(2)).toBe('12000.00')
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)
  })

  it('assigning to an overdue loan values the payment on the deposit date: no penalty for the days after it', async () => {
    const member = await createMember('loan')
    // due 20 days ago (well past the grace window today); the money arrived 2 days after the due date
    const loan = await createDueLoan(member.id, 20000, 20)
    const valueDate = addDays(today, -18).toISOString().slice(0, 10)
    const deposit = await record({ amount: 20000, valueDate })
    const other = await createMember('loan_other')

    // someone else's loan is refused
    await expect(
      prisma.$transaction((tx) =>
        assignUnidentifiedDeposit(tx, {
          actor: staff,
          depositId: deposit.id,
          memberId: other.id,
          target: { type: 'LOAN', id: loan.id },
          reason: 'wrong member',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TARGET' })

    const res = await prisma.$transaction((tx) =>
      assignUnidentifiedDeposit(tx, {
        actor: staff,
        depositId: deposit.id,
        memberId: member.id,
        target: { type: 'LOAN', id: loan.id },
        reason: 'Narration names the borrower',
      }),
    )
    expect(formatDateOnly(res.payment.valueDate)).toBe(valueDate)
    const allocations = await prisma.paymentAllocation.findMany({ where: { paymentId: res.payment.id } })
    const toLoan = allocations.filter((a) => a.targetType === 'LOAN').reduce((s, a) => s + Number(a.amount), 0)
    expect(toLoan).toBeCloseTo(20000, 2)

    const active = await prisma.loanPenaltyAccrual.findMany({ where: { instalment: { loanId: loan.id }, reversedAt: null } })
    expect(active).toHaveLength(0)
    const inst = await prisma.loanInstalment.findFirstOrThrow({ where: { loanId: loan.id } })
    expect(inst.principalPaid.toFixed(2)).toBe('20000.00')
    expect(inst.status).toBe(PaymentPeriodStatus.COMPLETED)
  })

  it('matching a pending receipt confirms it from suspense on the deposit value date — cash is counted once', async () => {
    const member = await createMember('match')
    const reference = ref()
    const depositDate = addDays(today, -6).toISOString().slice(0, 10)
    const deposit = await record({ amount: 30000, valueDate: depositDate, bankReference: reference })
    // the member says they paid a day later than the bank shows
    const { submission } = await createPaymentSubmission({
      memberId: member.id,
      claimedAmount: 30000,
      paidOn: addDays(today, -5).toISOString().slice(0, 10),
      bankReference: reference,
      purpose: 'WALLET_TOPUP',
      targets: [],
    })

    const res = await prisma.$transaction((tx) =>
      matchUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, submissionId: submission.id, reason: 'Same reference' }),
    )
    expect(res.deposit.status).toBe(UnidentifiedDepositStatus.MATCHED)
    expect(res.deposit.matchedSubmissionId).toBe(submission.id)
    expect(res.payment.source).toBe(PaymentSource.SUSPENSE_MATCH)
    expect(formatDateOnly(res.payment.valueDate)).toBe(depositDate)
    const confirmed = await prisma.paymentSubmission.findUniqueOrThrow({ where: { id: submission.id } })
    expect(confirmed.status).toBe(PaymentSubmissionStatus.CONFIRMED)
    expect(formatDateOnly(confirmed.valueDate!)).toBe(depositDate)

    // (other suites post cash in parallel, so only this deposit's and payment's entries are compared)
    expect(await cashLinesFor([deposit.id, res.payment.id])).toBeCloseTo(30000, 2)
    const matchEntry = await prisma.journalEntry.findFirstOrThrow({ where: { sourceType: 'PAYMENT', sourceId: res.payment.id }, include: { lines: true } })
    expect(matchEntry.lines.some((l) => l.accountType === LedgerAccountType.COOPERATIVE_CASH)).toBe(false)
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)
    expect((await getWalletBalance(member.id)).toFixed(2)).toBe('30000.00')

    // neither the receipt nor the deposit can be used again
    await expect(confirmPaymentSubmission({ submissionId: submission.id, confirmedById: staff.id })).resolves.toMatchObject({
      isReplay: true,
    })
    const deposit2 = await record({ amount: 30000 })
    await expect(
      prisma.$transaction((tx) =>
        matchUnidentifiedDeposit(tx, { actor: staff, depositId: deposit2.id, submissionId: submission.id, reason: 'twice?' }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })
  })

  it('refund posts Dr suspense / Cr cash once, with evidence and a valid account', async () => {
    const valueDate = addDays(today, -4).toISOString().slice(0, 10)
    const deposit = await record({ amount: 5000, valueDate })
    const refund = async (over: Partial<Parameters<typeof refundUnidentifiedDeposit>[1]> = {}) => {
      const file = await evidence(staff.id)
      return prisma.$transaction((tx) =>
        refundUnidentifiedDeposit(tx, {
          actor: staff,
          depositId: deposit.id,
          recipientName: 'Unknown Sender',
          bankName: 'Access Bank',
          accountNumber: '0123456789',
          bankReference: `${prefix}-RFD`,
          valueDate: today,
          evidenceFileId: file.id,
          reason: 'Sender asked for it back',
          ...over,
        }),
      )
    }
    await expect(refund({ accountNumber: '12345' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(refund({ valueDate: addDays(today, -5).toISOString().slice(0, 10) })).rejects.toMatchObject({
      code: 'INVALID_DATE',
    })
    await expect(refund({ reason: 'no' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' })

    const res = await refund()
    expect(res.deposit.status).toBe(UnidentifiedDepositStatus.REFUNDED)
    expect(res.deposit.refundJournalEntryId).toBe(res.journalEntryId)
    expect(await cashLinesFor([deposit.id])).toBeCloseTo(0, 2)
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)
    await expect(refund()).rejects.toMatchObject({ code: 'STALE_STATE' })

    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { entityId: deposit.id, action: 'RECONCILIATION.DEPOSIT_REFUNDED' },
    })
    expect(JSON.stringify(audit.metadata)).not.toContain('0123456789')
  })

  it('concurrent assign and refund: exactly one wins', async () => {
    const member = await createMember('race')
    const deposit = await record({ amount: 7000 })
    const file = await evidence(staff.id)
    const results = await Promise.allSettled([
      prisma.$transaction((tx) =>
        assignUnidentifiedDeposit(tx, { actor: staff, depositId: deposit.id, memberId: member.id, reason: 'race assign' }),
      ),
      prisma.$transaction((tx) =>
        refundUnidentifiedDeposit(tx, {
          actor: staff,
          depositId: deposit.id,
          recipientName: 'Someone',
          bankName: 'GTBank',
          accountNumber: '0123456789',
          bankReference: 'RACE',
          valueDate: today,
          evidenceFileId: file.id,
          reason: 'race refund',
        }),
      ),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason.code).toBe('STALE_STATE')
    expect(await suspenseNet(deposit.id)).toBeCloseTo(0, 2)
  })

  it('bank reconciliation: difference = ledger − statement; unexplained differences cannot be marked reconciled', async () => {
    // a date no other test posts on: far in the past, random per run
    const asOf = formatDateOnly(addDays(today, -(2000 + Math.floor(Math.random() * 3000))))
    const before = await getLedgerCashBalance(prisma, asOf)
    const d1 = await record({ amount: 1000, valueDate: asOf })
    const d2 = await record({ amount: 2500.25, valueDate: asOf })
    const ledger = await getLedgerCashBalance(prisma, asOf)
    expect(ledger.minus(before).toFixed(2)).toBe('3500.25')

    // the statement shows only the first credit
    const rec = await prisma.$transaction((tx) =>
      openBankReconciliation(tx, { actor: staff, asOfDate: asOf, periodStart: asOf, statementBalance: before.plus(1000).toFixed(2) }),
    )
    expect(rec.status).toBe(BankReconciliationStatus.OPEN)
    expect(rec.difference.toFixed(2)).toBe('2500.25')
    await expect(
      prisma.$transaction((tx) =>
        openBankReconciliation(tx, { actor: staff, asOfDate: asOf, statementBalance: 0 }),
      ),
    ).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })

    let view = await getBankReconciliationView(prisma, rec.id)
    const ids = view.entries.map((e) => e.journalEntryId)
    expect(ids).toContain(d1.depositJournalEntryId)
    expect(ids).toContain(d2.depositJournalEntryId)
    expect(view.difference).toBe('2500.25')
    expect(view.totals.unmatchedCount).toBe(view.entries.length)
    expect(view.depositsInPeriod.map((d) => d.id)).toEqual(expect.arrayContaining([d1.id, d2.id]))

    await prisma.$transaction((tx) =>
      setReconciliationItemMatched(tx, { actor: staff, reconciliationId: rec.id, journalEntryId: d1.depositJournalEntryId!, matched: true }),
    )
    // an entry outside the period cannot be ticked
    const outside = await record({ amount: 10 })
    await expect(
      prisma.$transaction((tx) =>
        setReconciliationItemMatched(tx, {
          actor: staff,
          reconciliationId: rec.id,
          journalEntryId: outside.depositJournalEntryId!,
          matched: true,
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TARGET' })

    view = await getBankReconciliationView(prisma, rec.id)
    expect(view.entries.find((e) => e.journalEntryId === d1.depositJournalEntryId)?.matched).toBe(true)
    expect(view.entries.find((e) => e.journalEntryId === d2.depositJournalEntryId)?.matched).toBe(false)

    await expect(
      prisma.$transaction((tx) => closeBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, outcome: 'RECONCILED' })),
    ).rejects.toMatchObject({ code: 'UNEXPLAINED_DIFFERENCE' })
    await expect(
      prisma.$transaction((tx) =>
        closeBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, outcome: 'DISCREPANCY', explanation: 'short' }),
      ),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const disc = await prisma.$transaction((tx) =>
      closeBankReconciliation(tx, {
        actor: staff,
        reconciliationId: rec.id,
        outcome: 'DISCREPANCY',
        explanation: 'Second credit not on statement; asked the bank',
      }),
    )
    expect(disc.status).toBe(BankReconciliationStatus.DISCREPANCY)

    // the bank sends a corrected statement: balance now includes both credits, every entry ticked
    await prisma.$transaction((tx) =>
      updateBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, statementBalance: ledger.toFixed(2) }),
    )
    view = await getBankReconciliationView(prisma, rec.id)
    expect(view.difference).toBe('0.00')
    for (const e of view.entries.filter((x) => !x.matched)) {
      await prisma.$transaction((tx) =>
        setReconciliationItemMatched(tx, { actor: staff, reconciliationId: rec.id, journalEntryId: e.journalEntryId, matched: true }),
      )
    }
    await expect(
      prisma.$transaction((tx) => closeBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, outcome: 'DISCREPANCY', explanation: 'nothing at all here' })),
    ).rejects.toMatchObject({ code: 'NO_DISCREPANCY' })
    const closed = await prisma.$transaction((tx) =>
      closeBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, outcome: 'RECONCILED' }),
    )
    expect(closed.status).toBe(BankReconciliationStatus.RECONCILED)
    expect(closed.difference.toFixed(2)).toBe('0.00')

    // closed records are final
    await expect(
      prisma.$transaction((tx) =>
        updateBankReconciliation(tx, { actor: staff, reconciliationId: rec.id, statementBalance: 1 }),
      ),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })

    // a later back-dated posting shows up as a change against the saved ledger balance
    await record({ amount: 1, valueDate: asOf })
    view = await getBankReconciliationView(prisma, rec.id)
    expect(view.ledgerChangedSinceSaved).toBe(true)
    expect(view.difference).toBe('1.00')

    const audits = await prisma.auditEvent.findMany({ where: { entityId: rec.id }, select: { action: true } })
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'RECONCILIATION.STATEMENT_OPENED',
        'RECONCILIATION.ITEM_TICKED',
        'RECONCILIATION.STATEMENT_UPDATED',
        'RECONCILIATION.STATEMENT_CLOSED',
      ]),
    )
  })

  it('reconciling with a non-zero difference is allowed only with an explanation', async () => {
    const asOf = formatDateOnly(addDays(today, -(5100 + Math.floor(Math.random() * 3000))))
    const d = await record({ amount: 400, valueDate: asOf })
    const ledger = await getLedgerCashBalance(prisma, asOf)
    const rec = await prisma.$transaction((tx) =>
      openBankReconciliation(tx, { actor: staff, asOfDate: asOf, periodStart: asOf, statementBalance: ledger.minus(50).toFixed(2) }),
    )
    await prisma.$transaction((tx) =>
      setReconciliationItemMatched(tx, { actor: staff, reconciliationId: rec.id, journalEntryId: d.depositJournalEntryId!, matched: true }),
    )
    const closed = await prisma.$transaction((tx) =>
      closeBankReconciliation(tx, {
        actor: staff,
        reconciliationId: rec.id,
        outcome: 'RECONCILED',
        explanation: 'Bank charge of 50 not yet in the ledger',
      }),
    )
    expect(closed.status).toBe(BankReconciliationStatus.RECONCILED)
    expect(closed.difference.toFixed(2)).toBe('50.00')
    expect(closed.differenceExplanation).toContain('Bank charge')
  })

  it('the export lists cash movements with references and member numbers, without names or account numbers', async () => {
    const asOf = formatDateOnly(addDays(today, -(8200 + Math.floor(Math.random() * 3000))))
    const deposit = await record({ amount: 777, valueDate: asOf, bankReference: `=HYPERLINK("x")-${++n}` })
    const csv = await buildReconciliationExportCsv(prisma, asOf, asOf)
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe('value_date,category,reference,member_number,amount,posted_by,journal_entry_id,source_type,source_description')
    const row = lines.find((l) => l.includes(deposit.depositJournalEntryId!))!
    expect(row).toContain('"Unidentified deposit"')
    expect(row).toContain('"777.00"')
    // quotes are doubled; the cell starts with the deposit number, so it is not a formula
    expect(row).toContain(`"${deposit.depositNumber} · =HYPERLINK(""x"")-`)
    expect(row).not.toContain('Unknown Sender')
  })

  it('flags unmatched deposits older than the alert setting', async () => {
    const before = await getAgeingUnmatchedDeposits(prisma, today)
    await record({ amount: 300, valueDate: addDays(today, -8).toISOString().slice(0, 10) })
    await record({ amount: 300, valueDate: addDays(today, -6).toISOString().slice(0, 10) })
    const after = await getAgeingUnmatchedDeposits(prisma, today)
    expect(after.alertDays).toBe(7)
    expect(after.count).toBe(before.count + 1)
  })

  it('P4-02: the ageing job flags each overdue deposit once and notifies reconciliation staff', async () => {
    const old = await record({ amount: 410, valueDate: addDays(today, -9).toISOString().slice(0, 10) })
    const fresh = await record({ amount: 420, valueDate: addDays(today, -3).toISOString().slice(0, 10) })

    const first = await runUnidentifiedDepositAgeingJob({ today })
    expect(first.depositIds).toContain(old.id)
    expect(first.depositIds).not.toContain(fresh.id)
    const flags = () =>
      prisma.auditEvent.count({
        where: { action: AuditAction.UNIDENTIFIED_DEPOSIT_AGEING_FLAGGED, entityId: { in: [old.id, fresh.id] } },
      })
    expect(await flags()).toBe(1)

    const notices = await prisma.notification.findMany({
      where: { recipientId: staff.id, type: NotificationEventType.UNIDENTIFIED_DEPOSIT_AGEING },
    })
    expect(notices.map((x) => x.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    const inApp = notices.find((x) => x.channel === 'IN_APP')
    expect(inApp?.linkPath).toBe('/admin/reconciliation/unidentified')
    expect(inApp?.body).toContain('unmatched for more than 7 days')

    // A second run the same day flags nothing new and sends nothing new.
    const second = await runUnidentifiedDepositAgeingJob({ today })
    expect(second.depositIds).not.toContain(old.id)
    expect(await flags()).toBe(1)
    if (second.newlyFlagged === 0) {
      expect(
        await prisma.notification.count({
          where: { recipientId: staff.id, type: NotificationEventType.UNIDENTIFIED_DEPOSIT_AGEING },
        }),
      ).toBe(notices.length)
    }

    // Six days later the newer deposit is overdue too and is flagged on its own.
    const later = await runUnidentifiedDepositAgeingJob({ today: addDays(today, 6).toISOString().slice(0, 10) })
    expect(later.depositIds).toContain(fresh.id)
    expect(later.depositIds).not.toContain(old.id)
    expect(await flags()).toBe(2)
  })

  it('actions need RECONCILIATION_MANAGE; refunds need step-up', async () => {
    const outsider = await createStaff('outsider', [AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    signInAs(outsider.id, UserRole.ADMIN)
    const file = await evidence(outsider.id)
    const denied = await recordUnidentifiedDepositAction({
      amount: 100,
      valueDate: today,
      bankReference: ref(),
      evidenceFileId: file.id,
      reason: 'should not work',
      idempotencyKey: `${prefix}-denied-1`,
    })
    expect(denied.success).toBe(false)
    expect(denied.code).toBe('FORBIDDEN')
    expect((await getUnidentifiedDepositsPage()).success).toBe(false)

    const member = await createMember('action')
    signInAs(staff.id, UserRole.ADMIN)
    const deposit = await record({ amount: 600 })
    const assignedDenied = await (async () => {
      signInAs(outsider.id, UserRole.ADMIN)
      return assignUnidentifiedDepositAction({ depositId: deposit.id, memberId: member.id, targetType: 'WALLET', reason: 'nope nope' })
    })()
    expect(assignedDenied.code).toBe('FORBIDDEN')

    // refund without step-up is refused, with step-up it goes through
    const plain = await newSession(staff.id, false)
    signInAs(staff.id, UserRole.ADMIN, plain.id)
    const refundInput = async () => ({
      depositId: deposit.id,
      recipientName: 'Sender',
      bankName: 'GTBank',
      accountNumber: '0123456789',
      bankReference: 'RFD-ACT',
      valueDate: today,
      evidenceFileId: (await evidence(staff.id)).id,
      reason: 'Returned to sender',
    })
    const noStepUp = await refundUnidentifiedDepositAction(await refundInput())
    expect(noStepUp.code).toBe('STEP_UP_REQUIRED')
    signInAs(staff.id, UserRole.ADMIN, staffSessionId)
    const ok = await refundUnidentifiedDepositAction(await refundInput())
    expect(ok.success).toBe(true)

    const page = await getUnidentifiedDepositsPage('REFUNDED')
    expect(page.success).toBe(true)
    const row = page.data?.rows.find((r) => r.id === deposit.id)
    expect(row?.refund?.accountNumberMasked).not.toBe('0123456789')
  })

  it('authorization matrix: anonymous, members and staff without RECONCILIATION_MANAGE get nothing', async () => {
    const outsider = await createStaff('matrix', [AdminPermission.TRANSACTIONS_REVIEW, AdminPermission.AUDIT_READ])
    const member = await createMember('matrix_member')
    const uuid = '00000000-0000-4000-8000-0000000000aa'
    const calls: [string, () => Promise<{ success: boolean; code?: string }>][] = [
      ['record', () => reconciliationActions.recordUnidentifiedDepositAction({ amount: 1, valueDate: today, bankReference: 'X', evidenceFileId: uuid, reason: 'reason', idempotencyKey: `${prefix}-matrix` })],
      ['assign', () => reconciliationActions.assignUnidentifiedDepositAction({ depositId: uuid, memberId: uuid, targetType: 'WALLET', reason: 'reason' })],
      ['match', () => reconciliationActions.matchUnidentifiedDepositAction({ depositId: uuid, submissionId: uuid, reason: 'reason' })],
      ['refund', () => reconciliationActions.refundUnidentifiedDepositAction({ depositId: uuid, recipientName: 'a', bankName: 'b', accountNumber: '0123456789', bankReference: 'c', valueDate: today, evidenceFileId: uuid, reason: 'reason' })],
      ['open', () => reconciliationActions.openBankReconciliationAction({ asOfDate: today, statementBalance: 0 })],
      ['update', () => reconciliationActions.updateBankReconciliationAction({ reconciliationId: uuid, statementBalance: 1 })],
      ['tick', () => reconciliationActions.setReconciliationItemMatchedAction({ reconciliationId: uuid, journalEntryId: uuid, matched: true })],
      ['close', () => reconciliationActions.closeBankReconciliationAction({ reconciliationId: uuid, outcome: 'RECONCILED' })],
      ['list', () => reconciliationQueries.getUnidentifiedDepositsPage()],
      ['suggest', () => reconciliationQueries.getDepositMatchSuggestions(uuid)],
      ['search', () => reconciliationQueries.searchMembersForAssignment('P310')],
      ['overview', () => reconciliationQueries.getReconciliationsOverview()],
      ['detail', () => reconciliationQueries.getReconciliationDetail(uuid)],
      ['alert', () => reconciliationQueries.getUnmatchedDepositAlert()],
    ]
    expect(calls.length).toBe(Object.keys(reconciliationActions).length + Object.keys(reconciliationQueries).length)

    for (const who of ['anonymous', 'member', 'outsider'] as const) {
      if (who === 'anonymous') mockSessionHolder.session = null
      else if (who === 'member') signInAs(member.id, UserRole.USER)
      else signInAs(outsider.id, UserRole.ADMIN)
      for (const [name, call] of calls) {
        const res = await call()
        expect(res.success, `${who} → ${name}`).toBe(false)
        if (who !== 'anonymous' && 'code' in res && res.code) {
          expect(['FORBIDDEN', 'UNAUTHENTICATED', 'MFA_CHALLENGE_REQUIRED'], `${who} → ${name}`).toContain(res.code)
        }
      }
    }
    expect(await prisma.bankReconciliation.count({ where: { createdById: outsider.id } })).toBe(0)
  })
})
