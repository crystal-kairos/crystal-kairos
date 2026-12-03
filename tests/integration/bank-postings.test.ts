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
  BankStatementPostingKind,
  BankStatementPostingStatus,
  LedgerAccountType,
  UserRole,
} from '@/generated/prisma/enums'
import type { StaffActor } from '@/lib/authz/guards'
import { addDays, formatDateOnly, lagosToday } from '@/lib/domain/dates'
import {
  approveBankStatementPosting,
  cancelBankStatementPosting,
  draftBankStatementPosting,
  latestReconciledDate,
  rejectBankStatementPosting,
  reverseBankStatementPosting,
} from '@/lib/services/bank-statement-posting.service'
import {
  closeBankReconciliation,
  getBankReconciliationView,
  getLedgerCashBalance,
  listCashEntries,
  openBankReconciliation,
  setReconciliationItemMatched,
} from '@/lib/services/reconciliation.service'
import * as bankPostingActions from '@/models/reconciliation/bank-postings'

/*
 * P3-10B (OQ-30): bank charges and interest drafted by staff, posted only after OWNER approval.
 * Dates: items use recent dates (within ~1000 days); the only RECONCILED record this file creates is
 * about 2000 days back (just after the latest reconciled date), so it never blocks later runs.
 */

const prefix = `p310b_${Date.now()}`
const today = lagosToday()
const daysAgo = (n: number) => formatDateOnly(addDays(today, -n))

describe('P3-10B — bank charges and interest with owner approval (OQ-30)', () => {
  let staff: StaffActor
  let otherStaff: StaffActor
  let owner: StaffActor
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
      data: { email: `${prefix}_${tag}@kairos.test`, name: `P310B ${tag}`, role: UserRole.ADMIN, isActive: true, mfaEnabled: true },
    })
    for (const permission of permissions) {
      await prisma.adminPermissionGrant.create({ data: { adminUserId: u.id, permission, grantedById: u.id } })
    }
    return { id: u.id, role: UserRole.ADMIN, permissions } as unknown as StaffActor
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

  async function draft(
    opts: {
      kind?: BankStatementPostingKind
      amount?: number
      valueDate?: string
      bankReference?: string | null
      actor?: StaffActor
      key?: string
    } = {},
  ) {
    const actor = opts.actor ?? staff
    const file = await evidence(actor.id)
    const res = await prisma.$transaction((tx) =>
      draftBankStatementPosting(tx, {
        actor,
        kind: opts.kind ?? BankStatementPostingKind.BANK_CHARGE,
        amount: opts.amount ?? 53.75,
        valueDate: opts.valueDate ?? daysAgo(3),
        statementNarration: 'SMS ALERT CHARGES',
        bankReference: opts.bankReference === undefined ? null : opts.bankReference,
        evidenceFileId: file.id,
        reason: 'On the statement, not in the ledger',
        idempotencyKey: opts.key ?? `${prefix}:draft:${++n}`,
      }),
    )
    return res.posting
  }

  const approve = (postingId: string, actor: StaffActor = owner) =>
    prisma.$transaction((tx) => approveBankStatementPosting(tx, { actor, postingId }))

  async function linesOf(journalEntryId: string) {
    return prisma.journalLine.findMany({ where: { journalEntryId }, orderBy: { debit: 'desc' } })
  }

  beforeAll(async () => {
    staff = await createStaff('recon', [AdminPermission.RECONCILIATION_MANAGE])
    otherStaff = await createStaff('recon2', [AdminPermission.RECONCILIATION_MANAGE])
    const o = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
    owner = { id: o.id, role: UserRole.OWNER, permissions: [] } as unknown as StaffActor
  })

  afterAll(async () => {
    mockSessionHolder.session = null
    await prisma.$disconnect()
  })

  it('a draft posts nothing; owner approval posts Dr BANK_CHARGES_EXPENSE / Cr cash on the statement date', async () => {
    const valueDate = daysAgo(4)
    const posting = await draft({ amount: 53.75, valueDate })
    expect(posting.status).toBe(BankStatementPostingStatus.PENDING_APPROVAL)
    expect(posting.postingNumber).toMatch(/^BSP-/)
    expect(posting.journalEntryId).toBeNull()
    expect(await prisma.journalEntry.count({ where: { sourceId: posting.id } })).toBe(0)
    const file = await prisma.storedFile.findUniqueOrThrow({ where: { id: posting.evidenceFileId } })
    expect(file.associatedType).toBe('BANK_STATEMENT_POSTING')

    const posted = await approve(posting.id)
    expect(posted.status).toBe(BankStatementPostingStatus.POSTED)
    expect(posted.decidedById).toBe(owner.id)
    const entry = await prisma.journalEntry.findUniqueOrThrow({ where: { id: posted.journalEntryId! } })
    expect(formatDateOnly(entry.effectiveDate)).toBe(valueDate)
    expect(entry.idempotencyKey).toBe(`bank-statement-posting:${posting.id}`)
    const lines = await linesOf(entry.id)
    expect(lines.map((l) => [l.accountType, Number(l.debit), Number(l.credit)])).toEqual([
      [LedgerAccountType.BANK_CHARGES_EXPENSE, 53.75, 0],
      [LedgerAccountType.COOPERATIVE_CASH, 0, 53.75],
    ])

    // shows in the reconciliation cash list with its number
    const cash = await listCashEntries(prisma, valueDate, valueDate)
    const row = cash.find((c) => c.journalEntryId === entry.id)
    expect(row?.category).toBe('Bank charge')
    expect(row?.amount).toBe('-53.75')
    expect(row?.reference).toContain(posting.postingNumber)

    const audit = await prisma.auditEvent.findMany({ where: { entityId: posting.id }, orderBy: { createdAt: 'asc' } })
    expect(audit.map((a) => a.action)).toEqual(['RECONCILIATION.BANK_POSTING_DRAFTED', 'RECONCILIATION.BANK_POSTING_APPROVED'])
    expect(audit[1].actorId).toBe(owner.id)
  })

  it('bank interest posts Dr cash / Cr BANK_INTEREST_INCOME', async () => {
    const posting = await draft({ kind: BankStatementPostingKind.BANK_INTEREST, amount: 1200.5 })
    const posted = await approve(posting.id)
    const lines = await linesOf(posted.journalEntryId!)
    expect(lines.map((l) => [l.accountType, Number(l.debit), Number(l.credit)])).toEqual([
      [LedgerAccountType.COOPERATIVE_CASH, 1200.5, 0],
      [LedgerAccountType.BANK_INTEREST_INCOME, 0, 1200.5],
    ])
  })

  it('only the owner approves, rejects or reverses; a decided item cannot be decided again', async () => {
    const posting = await draft()
    await expect(approve(posting.id, staff)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      prisma.$transaction((tx) => rejectBankStatementPosting(tx, { actor: staff, postingId: posting.id, reason: 'not mine to say' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    await expect(
      prisma.$transaction((tx) => rejectBankStatementPosting(tx, { actor: owner, postingId: posting.id, reason: 'no' })),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
    const rejected = await prisma.$transaction((tx) =>
      rejectBankStatementPosting(tx, { actor: owner, postingId: posting.id, reason: 'Not on our statement' }),
    )
    expect(rejected.status).toBe(BankStatementPostingStatus.REJECTED)
    expect(rejected.decisionNote).toBe('Not on our statement')
    await expect(approve(posting.id)).rejects.toMatchObject({ code: 'STALE_STATE' })
    expect(await prisma.journalEntry.count({ where: { sourceId: posting.id } })).toBe(0)
  })

  it('two approvals at once post exactly one journal entry', async () => {
    const posting = await draft()
    const results = await Promise.allSettled([approve(posting.id), approve(posting.id)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(failed.reason.code).toBe('STALE_STATE')
    expect(await prisma.journalEntry.count({ where: { sourceId: posting.id } })).toBe(1)
  })

  it('the drafter (or the owner) can cancel a draft; other staff cannot', async () => {
    const posting = await draft()
    await expect(
      prisma.$transaction((tx) => cancelBankStatementPosting(tx, { actor: otherStaff, postingId: posting.id })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const cancelled = await prisma.$transaction((tx) =>
      cancelBankStatementPosting(tx, { actor: staff, postingId: posting.id, reason: 'Entered twice' }),
    )
    expect(cancelled.status).toBe(BankStatementPostingStatus.CANCELLED)
    await expect(approve(posting.id)).rejects.toMatchObject({ code: 'STALE_STATE' })

    const second = await draft({ actor: otherStaff })
    const byOwner = await prisma.$transaction((tx) => cancelBankStatementPosting(tx, { actor: owner, postingId: second.id }))
    expect(byOwner.status).toBe(BankStatementPostingStatus.CANCELLED)
  })

  it('refuses the same statement line twice (by bank reference), replays the same request and checks inputs', async () => {
    const reference = `${prefix}-CHG-1`
    const key = `${prefix}:same-key`
    const first = await draft({ bankReference: reference, amount: 26.88, key })
    // the same request again (double click) returns the same item
    const replay = await draft({ bankReference: reference, amount: 26.88, key })
    expect(replay.id).toBe(first.id)
    await expect(draft({ bankReference: ` ${reference.toLowerCase()} `, amount: 26.88 })).rejects.toMatchObject({
      code: 'DUPLICATE_POSTING',
    })
    // identical charges without a reference are allowed (one fee per transfer is common)
    const a = await draft({ amount: 26.88, valueDate: daysAgo(6) })
    const b = await draft({ amount: 26.88, valueDate: daysAgo(6) })
    expect(a.id).not.toBe(b.id)

    await expect(draft({ amount: 0 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(draft({ amount: 10.555 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(draft({ valueDate: formatDateOnly(addDays(today, 1)) })).rejects.toMatchObject({ code: 'INVALID_DATE' })

    // evidence uploaded by someone else is refused
    const foreign = await evidence(otherStaff.id)
    await expect(
      prisma.$transaction((tx) =>
        draftBankStatementPosting(tx, {
          actor: staff,
          kind: BankStatementPostingKind.BANK_CHARGE,
          amount: 10,
          valueDate: daysAgo(2),
          statementNarration: 'STAMP DUTY',
          evidenceFileId: foreign.id,
          reason: 'On the statement',
          idempotencyKey: `${prefix}:foreign`,
        }),
      ),
    ).rejects.toMatchObject({ code: 'EVIDENCE_INVALID' })
  })

  it('a reconciled period is closed: no drafts or approvals dated on or before it (A-21)', async () => {
    // A date after every RECONCILED statement so far, and after the far-past dates the P3-10 tests
    // reconcile (≤ 2000 days ago), so a parallel run cannot close it first; still far enough back
    // that it never blocks the recent dates the other tests use.
    const latest = await latestReconciledDate(prisma)
    const floor = addDays(today, -1999)
    const asOf = formatDateOnly(latest && latest.getTime() >= floor.getTime() ? addDays(latest, 1) : floor)
    const pending = await draft({ valueDate: daysAgo(1) }) // recent: allowed
    const ledger = await getLedgerCashBalance(prisma, asOf)
    const rec = await prisma.$transaction((tx) =>
      openBankReconciliation(tx, { actor: staff, asOfDate: asOf, periodStart: asOf, statementBalance: ledger.toFixed(2) }),
    )
    const entries = await listCashEntries(prisma, asOf, asOf)
    for (const e of entries) {
      await prisma.$transaction((tx) =>
        setReconciliationItemMatched(tx, { actor: staff, reconciliationId: rec.id, journalEntryId: e.journalEntryId, matched: true }),
      )
    }
    // a draft dated in the period, made while it was still open
    const early = await draft({ valueDate: asOf })
    await prisma.$transaction((tx) =>
      closeBankReconciliation(tx, {
        actor: staff,
        reconciliationId: rec.id,
        outcome: BankReconciliationStatus.RECONCILED,
        explanation: 'Charge drafted, waiting for the owner',
      }),
    )

    await expect(draft({ valueDate: asOf })).rejects.toMatchObject({ code: 'PERIOD_RECONCILED' })
    await expect(approve(early.id)).rejects.toMatchObject({ code: 'PERIOD_RECONCILED' })
    // recent items are unaffected
    expect((await approve(pending.id)).status).toBe(BankStatementPostingStatus.POSTED)
  })

  it('the owner reverses a posted item with an entry dated the reversal day', async () => {
    const posting = await draft({ amount: 75 })
    const posted = await approve(posting.id)
    await expect(
      prisma.$transaction((tx) => reverseBankStatementPosting(tx, { actor: staff, postingId: posting.id, reason: 'Bank refunded it' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const reversed = await prisma.$transaction((tx) =>
      reverseBankStatementPosting(tx, { actor: owner, postingId: posting.id, reason: 'Bank refunded the fee' }),
    )
    expect(reversed.status).toBe(BankStatementPostingStatus.REVERSED)
    const rev = await prisma.journalEntry.findUniqueOrThrow({ where: { id: reversed.reversalJournalEntryId! } })
    expect(rev.reversalOfId).toBe(posted.journalEntryId)
    expect(formatDateOnly(rev.effectiveDate)).toBe(today)
    const lines = await linesOf(rev.id)
    expect(lines.map((l) => [l.accountType, Number(l.debit), Number(l.credit)])).toEqual([
      [LedgerAccountType.COOPERATIVE_CASH, 75, 0],
      [LedgerAccountType.BANK_CHARGES_EXPENSE, 0, 75],
    ])
    await expect(
      prisma.$transaction((tx) => reverseBankStatementPosting(tx, { actor: owner, postingId: posting.id, reason: 'again please' })),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })
  })

  it('a reconciliation lists the items dated in its period; posted ones can be ticked', async () => {
    const asOf = daysAgo(30 + Math.floor(Math.random() * 970))
    const charge = await draft({ amount: 40, valueDate: asOf })
    const waiting = await draft({ kind: BankStatementPostingKind.BANK_INTEREST, amount: 15, valueDate: asOf })
    const posted = await approve(charge.id)
    const rec = await prisma.$transaction((tx) =>
      openBankReconciliation(tx, { actor: staff, asOfDate: asOf, periodStart: asOf, statementBalance: 0 }),
    )
    await prisma.$transaction((tx) =>
      setReconciliationItemMatched(tx, { actor: staff, reconciliationId: rec.id, journalEntryId: posted.journalEntryId!, matched: true }),
    )
    const view = await getBankReconciliationView(prisma, rec.id)
    const ids = view.bankPostingsInPeriod.map((b) => b.id)
    expect(ids).toEqual(expect.arrayContaining([charge.id, waiting.id]))
    expect(view.bankPostingsInPeriod.find((b) => b.id === waiting.id)?.status).toBe(BankStatementPostingStatus.PENDING_APPROVAL)
    const entry = view.entries.find((e) => e.journalEntryId === posted.journalEntryId)
    expect(entry?.matched).toBe(true)
    expect(entry?.category).toBe('Bank charge')
    // the draft is not in the ledger
    expect(view.entries.some((e) => e.reference?.includes(waiting.postingNumber))).toBe(false)
  })

  it('actions: staff draft and cancel; only the owner approves (with step-up), rejects and reverses; members get nothing', async () => {
    const file = await evidence(staff.id)
    const draftInput = {
      kind: BankStatementPostingKind.BANK_CHARGE,
      amount: '12.50',
      valueDate: daysAgo(2),
      statementNarration: 'VAT ON CHARGES',
      evidenceFileId: file.id,
      reason: 'From the statement',
      idempotencyKey: `${prefix}-action-key`,
    }

    // anonymous
    mockSessionHolder.session = null
    expect((await bankPostingActions.draftBankPostingAction(draftInput)).success).toBe(false)
    expect((await bankPostingActions.getBankPostings()).success).toBe(false)

    // a member
    const member = await prisma.user.create({
      data: { email: `${prefix}_member@kairos.test`, name: 'P310B member', role: UserRole.USER, isActive: true },
    })
    signInAs(member.id, UserRole.USER)
    expect((await bankPostingActions.draftBankPostingAction(draftInput)).success).toBe(false)
    expect((await bankPostingActions.getBankPostings()).success).toBe(false)
    expect((await bankPostingActions.getPendingBankPostingAlert()).data).toBeNull()

    // staff without RECONCILIATION_MANAGE
    const outsider = await createStaff('outsider', [AdminPermission.AUDIT_READ])
    signInAs(outsider.id, UserRole.ADMIN)
    expect((await bankPostingActions.draftBankPostingAction(draftInput)).success).toBe(false)

    // staff with RECONCILIATION_MANAGE drafts, cannot approve
    signInAs(staff.id, UserRole.ADMIN)
    const drafted = await bankPostingActions.draftBankPostingAction(draftInput)
    expect(drafted.success).toBe(true)
    const postingId = drafted.data!.id
    const staffApprove = await bankPostingActions.approveBankPostingAction({ postingId })
    expect(staffApprove.success).toBe(false)
    expect(staffApprove.code).toBe('FORBIDDEN')
    expect((await bankPostingActions.rejectBankPostingAction({ postingId, reason: 'nope nope' })).success).toBe(false)
    expect((await bankPostingActions.getPendingBankPostingAlert()).data).toBeNull()
    const list = await bankPostingActions.getBankPostings({ status: 'PENDING_APPROVAL' })
    expect(list.data?.rows.some((r) => r.id === postingId)).toBe(true)
    expect(list.data?.isOwner).toBe(false)

    // the owner: step-up required to approve
    const plain = await newSession(owner.id, false)
    signInAs(owner.id, UserRole.OWNER, plain.id)
    const alert = await bankPostingActions.getPendingBankPostingAlert()
    expect(alert.data?.count).toBeGreaterThanOrEqual(1)
    const noStepUp = await bankPostingActions.approveBankPostingAction({ postingId })
    expect(noStepUp.success).toBe(false)
    expect(noStepUp.code).toBe('STEP_UP_REQUIRED')
    const steppedUp = await newSession(owner.id, true)
    signInAs(owner.id, UserRole.OWNER, steppedUp.id)
    const ok = await bankPostingActions.approveBankPostingAction({ postingId, note: 'Matches the statement' })
    expect(ok.success).toBe(true)
    expect((await prisma.bankStatementPosting.findUniqueOrThrow({ where: { id: postingId } })).status).toBe(
      BankStatementPostingStatus.POSTED,
    )

    // reverse also needs step-up
    signInAs(owner.id, UserRole.OWNER, plain.id)
    const revNoStepUp = await bankPostingActions.reverseBankPostingAction({ postingId, reason: 'Entered by mistake' })
    expect(revNoStepUp.code).toBe('STEP_UP_REQUIRED')
    signInAs(owner.id, UserRole.OWNER, steppedUp.id)
    expect((await bankPostingActions.reverseBankPostingAction({ postingId, reason: 'Entered by mistake' })).success).toBe(true)

    // cancel through the action by the drafter
    signInAs(staff.id, UserRole.ADMIN)
    const second = await bankPostingActions.draftBankPostingAction({
      ...draftInput,
      evidenceFileId: (await evidence(staff.id)).id,
      idempotencyKey: `${prefix}-action-key-2`,
    })
    expect((await bankPostingActions.cancelBankPostingAction({ postingId: second.data!.id })).success).toBe(true)
    mockSessionHolder.session = null
  })
})
