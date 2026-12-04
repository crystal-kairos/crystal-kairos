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
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/services/recovery-notifications', () => ({
  deliverRecoveryNotices: vi.fn(async () => {}),
  emailRecoveryNotice: vi.fn(async () => {}),
}))

import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  AllocationTargetType,
  DisbursementStatus,
  GuaranteeState,
  GuaranteeType,
  LedgerAccountType,
  LoanStatus,
  PaymentComponentType,
  PaymentSource,
  PaymentStatus,
  PenaltyCapType,
  Relationship,
  SavingsFrequency,
  SavingsStatus,
  SavingsType,
  SavingsWithdrawalKind,
  SettlementCaseStatus,
  SettlementCaseType,
  SettlementContactMethod,
  SettlementDocumentKind,
  SettlementPayeeStatus,
  UserDeactivationReason,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/client'
import type { StaffActor } from '@/lib/authz/guards'
import type { IBankProvider } from '@/lib/banking/provider'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { lockSequence } from '@/lib/db/sequence'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { postJournalEntry } from '@/lib/services/ledger.service'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { requestWalletWithdrawal } from '@/lib/services/withdrawal.service'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { executeRecovery } from '@/lib/services/recovery.service'
import { runRecoveryCasesJob } from '@/lib/jobs/recovery-cases.job'
import { issueFinalNotice } from '@/lib/services/recovery.service'
import { assertNoSettlementCase } from '@/lib/services/settlement-freeze'
import {
  SETTLEMENT_TX_OPTIONS,
  addContactLog,
  addSettlementDocument,
  addSettlementPayee,
  approveSettlement,
  cancelSettlementCase,
  closeSettlementCase,
  computeSettlement,
  openSettlementCase,
  recordSettlementPayeePaid,
  removeSettlementPayee,
  startSettlementPayouts,
  type SettlementSummary,
} from '@/lib/services/settlement.service'
import * as settlementActions from '@/models/settlements/actions'
import { getSettlementCaseQuery, listSettlementCasesQuery } from '@/models/settlements/query'

const { approveSettlementAction, cancelSettlementCaseAction, openSettlementCaseAction } = settlementActions
import { authorizeAndResolveStoredFile } from '@/lib/storage/cloudinary'

const OWNER_ID = '00000000-0000-4000-8000-000000000001'
const D = (s: string | number) => new Prisma.Decimal(s)

describe('P3-11 — Member settlement cases (§2.13, A-16, D-18)', () => {
  const prefix = `p311_${Date.now()}`
  let n = 0
  let owner: StaffActor
  let manager: StaffActor // SETTLEMENTS_MANAGE
  let executor: StaffActor // RECOVERY_EXECUTE + RECOVERY_MANAGE
  let outsider: StaffActor // no settlement permission

  const fakeBank: IBankProvider = {
    listBanks: async () => [{ code: '058', name: 'GTBank' }],
    resolveAccount: async (bankCode, accountNumber) => ({
      bankCode,
      accountNumber,
      accountName: accountNumber.endsWith('9') ? 'SOMEONE ELSE ENTIRELY' : accountNumber.endsWith('1') ? 'ADA OBI' : 'CHIDI OBI',
    }),
  }

  const tx = <T,>(fn: (t: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, SETTLEMENT_TX_OPTIONS)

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

  async function createUser(tag: string, role: UserRole = UserRole.USER) {
    n++
    return prisma.user.create({
      data: {
        email: `${prefix}_${tag}_${n}@kairos.coop`,
        username: `${prefix}_${tag}_${n}`,
        name: `P311 ${tag}`,
        role,
        isActive: true,
        mfaEnabled: role !== UserRole.USER,
      },
    })
  }

  async function createStaff(tag: string, permissions: AdminPermission[]): Promise<StaffActor> {
    const u = await createUser(tag, UserRole.ADMIN)
    if (permissions.length) {
      await prisma.adminPermissionGrant.createMany({
        data: permissions.map((permission) => ({ adminUserId: u.id, permission, grantedById: u.id })),
      })
    }
    return { id: u.id, email: u.email, name: u.name, role: UserRole.ADMIN, sessionVersion: 0, permissions } as StaffActor
  }

  async function creditWallet(memberId: string, amount: number) {
    await postJournalEntry(prisma, {
      sourceType: 'TEST_WALLET_TOPUP',
      sourceId: memberId,
      idempotencyKey: `${prefix}-topup:${memberId}:${++n}`,
      description: 'Seed wallet',
      effectiveDate: parseDateOnly('2026-01-05'),
      lines: [
        { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
        { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY, memberId, accountRefType: 'WALLET', accountRefId: memberId, debit: 0, credit: amount },
      ],
    })
  }

  /** A confirmed fixed savings plan (12%, started 2026-01-01) with one principal lot. */
  async function createSavings(memberId: string, amount: number) {
    const savings = await prisma.savings.create({
      data: {
        userId: memberId,
        savingsType: SavingsType.FIXED,
        frequency: SavingsFrequency.ONCE,
        targetAmount: amount,
        durationMonths: 12,
        ratePercentSnapshot: 12,
        rateVersionSnapshot: 1,
        currentBalance: amount,
        totalDeposited: amount,
        status: SavingsStatus.ACTIVE,
        startDate: parseDateOnly('2026-01-01'),
        maturityDate: parseDateOnly('2027-01-01'),
      },
    })
    await prisma.$transaction(async (t) => {
      await lockSequence(t, 'PAY')
      const last = await t.payment.findFirst({ orderBy: { paymentNumber: 'desc' }, select: { paymentNumber: true } })
      const payment = await t.payment.create({
        data: {
          paymentNumber: formatSequentialNumber('PAY', nextSequenceAfter(last?.paymentNumber ?? null)),
          source: PaymentSource.RECEIPT,
          memberId,
          totalConfirmedAmount: amount,
          valueDate: parseDateOnly('2026-01-01'),
          status: PaymentStatus.CONFIRMED,
          confirmedById: manager.id,
          idempotencyKey: `${prefix}-savings:${savings.id}`,
        },
      })
      const entry = await postJournalEntry(t, {
        sourceType: 'TEST_SAVINGS_DEPOSIT',
        sourceId: savings.id,
        idempotencyKey: `${prefix}-savings-je:${savings.id}`,
        description: 'Seed savings',
        effectiveDate: parseDateOnly('2026-01-01'),
        lines: [
          { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: amount, credit: 0 },
          { accountType: LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY, memberId, accountRefType: 'SAVINGS', accountRefId: savings.id, debit: 0, credit: amount },
        ],
      })
      const alloc = await t.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          targetType: AllocationTargetType.SAVINGS,
          targetId: savings.id,
          componentType: PaymentComponentType.PRINCIPAL,
          amount,
          journalEntryId: entry.id,
        },
      })
      await t.savingsLot.create({
        data: { savingsId: savings.id, allocationId: alloc.id, principal: amount, valueDate: parseDateOnly('2026-01-01') },
      })
    })
    return savings
  }

  /** ₦300,000 loan, 0.5%/day (₦1,500) penalty capped at 10%; instalments of 50,000 + 15,000 due 10 Feb and 10 Mar. */
  async function createLoan(borrowerId: string, guarantorId: string | null = null, reserved = 50000) {
    const loan = await prisma.loan.create({
      data: {
        userId: borrowerId,
        requestedAmount: 300000,
        approvedAmount: 300000,
        duration: 6,
        interestRate: 5,
        purpose: 'P311 test',
        status: LoanStatus.ACTIVE,
        disbursedAt: parseDateOnly('2026-01-10'),
        latePenaltyDailyPercent: 0.5,
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: 10,
        approvedAt: new Date('2026-01-05T10:00:00Z'),
      },
    })
    const inst1 = await prisma.loanInstalment.create({
      data: { loanId: loan.id, instalmentNumber: 1, dueDate: parseDateOnly('2026-02-10'), principalDue: 50000, interestDue: 15000 },
    })
    await prisma.loanInstalment.create({
      data: { loanId: loan.id, instalmentNumber: 2, dueDate: parseDateOnly('2026-03-10'), principalDue: 50000, interestDue: 15000 },
    })
    if (guarantorId) {
      await prisma.guaranteeReservation.create({
        data: {
          guaranteeType: GuaranteeType.LOAN,
          guarantorId,
          applicantId: borrowerId,
          loanId: loan.id,
          requestedAmount: reserved,
          consentedAmount: reserved,
          reservedAmount: reserved,
          state: GuaranteeState.CONSENTED,
          consentedAt: new Date('2026-01-04T10:00:00Z'),
        },
      })
    }
    return { loan, inst1 }
  }

  async function addNok(userId: string) {
    return prisma.nextOfKin.create({
      data: {
        userId,
        name: 'Ada Obi',
        phoneNumber: '08030000000',
        relationship: Relationship.SPOUSE,
        bankName: 'GTBank',
        accountNumber: '0123456781',
        accountName: 'ADA OBI',
        occupation: 'Trader',
        address: '1 Test Street, Lagos',
      },
    })
  }

  async function storedFile(uploadedById: string) {
    return prisma.storedFile.create({
      data: {
        publicId: `${prefix}/settlement/${++n}`,
        secureUrl: `https://example.test/${prefix}/${n}.pdf`,
        purpose: 'settlement-documents',
        resourceType: 'raw',
        format: 'pdf',
        contentType: 'application/pdf',
        sizeBytes: 1000,
        uploadedById,
      },
    })
  }

  const open = (memberId: string, eventDate: string, today: string, type: SettlementCaseType = SettlementCaseType.DECEASED) =>
    tx((t) => openSettlementCase(t, { actor: manager, memberId, type, eventDate, reason: 'Family informed the office', today }))

  async function activePenalties(instalmentId: string) {
    return prisma.loanPenaltyAccrual.findMany({ where: { loanInstalmentId: instalmentId, reversedAt: null }, orderBy: { penaltyDate: 'asc' } })
  }

  async function ledgerBalance(accountType: LedgerAccountType, where: Prisma.JournalLineWhereInput) {
    const agg = await prisma.journalLine.aggregate({ where: { accountType, ...where }, _sum: { debit: true, credit: true } })
    return D(String(agg._sum.credit ?? 0)).minus(agg._sum.debit ?? 0)
  }

  beforeAll(async () => {
    owner = { id: OWNER_ID, email: 'owner@example.test', name: 'Test Owner', role: UserRole.OWNER, sessionVersion: 0, permissions: [] } as unknown as StaffActor
    manager = await createStaff('manager', [AdminPermission.SETTLEMENTS_MANAGE])
    executor = await createStaff('executor', [AdminPermission.RECOVERY_EXECUTE, AdminPermission.RECOVERY_MANAGE])
    outsider = await createStaff('outsider', [AdminPermission.RECOVERY_MANAGE])
  })

  afterAll(async () => {
    mockSessionHolder.session = null
  })

  it('opening a case freezes the account, revokes sessions, rejects open withdrawals and blocks new products', async () => {
    const m = await createUser('freeze')
    await creditWallet(m.id, 20000)
    const bank = await prisma.bankAccount.create({
      data: { userId: m.id, bankName: 'GTBank', bankCode: '058', accountNumber: `9${String(Date.now()).slice(-9)}`, accountName: 'P311 freeze', isPrimary: true, isVerified: true },
    })
    const w = await prisma.$transaction((t) =>
      requestWalletWithdrawal(t, { memberId: m.id, amount: 5000, bankAccountId: bank.id, idempotencyKey: `${prefix}:wd:${m.id}` }),
    )
    const session = await newSession(m.id, false)

    const c = await open(m.id, '2026-11-20', '2026-12-01')
    expect(c.caseNumber).toMatch(/^SET-/)

    const user = await prisma.user.findUniqueOrThrow({ where: { id: m.id } })
    expect(user.isActive).toBe(false)
    expect(user.deactivationReason).toBe(UserDeactivationReason.DECEASED)
    expect(user.sessionVersion).toBe(1)
    expect((await prisma.userSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt).not.toBeNull()
    expect((await prisma.walletWithdrawal.findUniqueOrThrow({ where: { id: w.id } })).status).toBe(WalletWithdrawalStatus.REJECTED)

    // New money-out and products are refused.
    await expect(
      prisma.$transaction((t) => requestWalletWithdrawal(t, { memberId: m.id, amount: 5000, bankAccountId: bank.id, idempotencyKey: `${prefix}:wd2:${m.id}` })),
    ).rejects.toMatchObject({ code: expect.stringMatching(/ACCOUNT_INACTIVE|SETTLEMENT_CASE_OPEN/) })
    await expect(assertNoSettlementCase(prisma, m.id, 'Applying for a loan')).rejects.toMatchObject({ code: 'MEMBER_IN_SETTLEMENT' })

    // One case per member; event date cannot be in the future; only USER members.
    await expect(open(m.id, '2026-11-20', '2026-12-01')).rejects.toMatchObject({ code: expect.any(String) })
    const other = await createUser('future')
    await expect(open(other.id, '2026-12-05', '2026-12-01')).rejects.toMatchObject({ code: 'FUTURE_DATE_NOT_ALLOWED' })
    await expect(open(manager.id, '2026-11-20', '2026-12-01')).rejects.toBeTruthy()

    // Audit of the opening.
    const audits = await prisma.auditEvent.findMany({ where: { entityId: c.id } })
    expect(audits.some((a) => a.outcome === 'SUCCESS')).toBe(true)
  })

  it('late penalties stop from the event date and catch up again when the case is cancelled (A-16)', async () => {
    const m = await createUser('penalty')
    const { loan, inst1 } = await createLoan(m.id)
    await recalculateLateness({ obligationType: 'LOAN', obligationId: loan.id, asOf: '2026-03-02' })
    const before = await activePenalties(inst1.id)

    const c = await open(m.id, '2026-02-25', '2026-03-02')
    const during = await activePenalties(inst1.id)
    expect(during.length).toBeGreaterThan(0)
    for (const a of during) expect(a.penaltyDate.toISOString().slice(0, 10) < '2026-02-25').toBe(true)
    // Penalties already accrued on or after the event date were reversed with the settlement reason.
    expect(before.some((a) => a.penaltyDate.toISOString().slice(0, 10) >= '2026-02-25')).toBe(true)
    const reversed = await prisma.loanPenaltyAccrual.findMany({ where: { loanInstalmentId: inst1.id, reversalReason: 'SETTLEMENT_EVENT_DATE' } })
    expect(reversed.length).toBe(before.length - during.length)

    // Recomputing later does not accrue past the stop date.
    await tx((t) => computeSettlement(t, { actor: manager, caseId: c.id, today: '2026-03-09' }))
    for (const a of await activePenalties(inst1.id)) expect(a.penaltyDate.toISOString().slice(0, 10) < '2026-02-25').toBe(true)

    // Cancelling is OWNER-only and restores the account; penalties then catch up.
    await expect(tx((t) => cancelSettlementCase(t, { actor: manager, caseId: c.id, reason: 'Opened in error' }))).rejects.toMatchObject({
      code: 'OWNER_REQUIRED',
    })
    await tx((t) => cancelSettlementCase(t, { actor: owner, caseId: c.id, reason: 'Opened in error', today: '2026-03-09' }))
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: m.id } })
    expect(restored.isActive).toBe(true)
    expect(restored.deactivationReason).toBeNull()
    const after = await activePenalties(inst1.id)
    expect(after.some((a) => a.penaltyDate.toISOString().slice(0, 10) >= '2026-02-25')).toBe(true)
    await expect(assertNoSettlementCase(prisma, m.id)).resolves.toBeUndefined()
  })

  it('computes the figures, applies the waterfall on OWNER approval, pays verified payees once with dual control and closes', async () => {
    const m = await createUser('full')
    const nok = await addNok(m.id)
    await creditWallet(m.id, 5000)
    const savings = await createSavings(m.id, 300000)
    const { loan, inst1 } = await createLoan(m.id)

    const c = await open(m.id, '2026-02-25', '2026-03-02')

    // Contact log and documents.
    await tx((t) =>
      addContactLog(t, {
        actor: manager,
        caseId: c.id,
        contactedOn: '2026-03-01',
        method: SettlementContactMethod.PHONE,
        contactPerson: 'Ada Obi',
        relationship: Relationship.SPOUSE,
        nextOfKinId: nok.id,
        summary: 'Informed of the death; asked for the certificate.',
        today: '2026-03-02',
      }),
    )
    const outsiderFile = await storedFile(outsider.id)
    await expect(
      tx((t) => addSettlementDocument(t, { actor: outsider, caseId: c.id, fileId: outsiderFile.id, kind: SettlementDocumentKind.DEATH_CERTIFICATE })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const certFile = await storedFile(manager.id)
    await tx((t) => addSettlementDocument(t, { actor: manager, caseId: c.id, fileId: certFile.id, kind: SettlementDocumentKind.DEATH_CERTIFICATE }))

    // Documents are private: members and staff without the permission cannot open them; views are audited.
    signInAs(m.id, UserRole.USER)
    await expect(authorizeAndResolveStoredFile(certFile.id)).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHORI[SZ]ED/) })
    signInAs(outsider.id, UserRole.ADMIN)
    await expect(authorizeAndResolveStoredFile(certFile.id)).rejects.toBeTruthy()
    signInAs(manager.id, UserRole.ADMIN)
    await expect(authorizeAndResolveStoredFile(certFile.id)).resolves.toMatchObject({ storedFile: { id: certFile.id } })
    expect(await prisma.auditEvent.count({ where: { actorId: manager.id, action: 'SETTLEMENT.DOCUMENT_VIEWED' } })).toBeGreaterThan(0)

    // Compute (no money moves).
    const journalCountBefore = await prisma.journalLine.count({ where: { memberId: m.id } })
    await tx((t) => computeSettlement(t, { actor: manager, caseId: c.id, today: '2026-03-02' }))
    const computed = await prisma.memberSettlementCase.findUniqueOrThrow({ where: { id: c.id } })
    expect(computed.status).toBe(SettlementCaseStatus.COMPUTED)
    const s = computed.summary as unknown as SettlementSummary

    // Hand-built check of the summary.
    const accruals = await prisma.savingsInterestAccrual.findMany({ where: { reversedAt: null, lot: { savingsId: savings.id } } })
    const interestToEvent = accruals.filter((a) => a.accrualDate.toISOString().slice(0, 10) <= '2026-02-25').reduce((x, a) => x.plus(a.amount), D(0))
    const penalties = (await activePenalties(inst1.id)).reduce((x, a) => x.plus(a.amount), D(0))
    expect(s.savingsPrincipal).toBe('300000.00')
    expect(s.savingsInterest).toBe(interestToEvent.toFixed(2))
    expect(s.wallet.available).toBe('5000.00')
    expect(s.loans).toHaveLength(1)
    expect(D(s.loans[0].penalties).toFixed(2)).toBe(penalties.toFixed(2))
    expect(D(s.loans[0].principal).toFixed(2)).toBe('100000.00')
    const funds = D(s.savingsPrincipal).plus(s.savingsInterest).plus(s.wallet.available).plus(s.eajoRefunds)
    expect(D(s.fundsTotal).toFixed(2)).toBe(funds.toFixed(2))
    expect(D(s.obligationsTotal).toFixed(2)).toBe(D(s.loans[0].total).toFixed(2))
    expect(D(s.appliedToObligations).toFixed(2)).toBe(D(s.obligationsTotal).toFixed(2))
    expect(D(s.netPayable).toFixed(2)).toBe(funds.minus(s.obligationsTotal).toFixed(2))
    expect(s.shortfall).toBe('0.00')
    expect(s.blockers).toEqual([])
    // Computing posted no money for the member beyond catch-up interest accruals.
    const newLines = await prisma.journalLine.findMany({ where: { memberId: m.id }, skip: journalCountBefore })
    expect(newLines.every((l) => l.accountType !== LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE)).toBe(true)

    // Approval: OWNER only, exact figures, step-up through the action.
    await expect(tx((t) => approveSettlement(t, { actor: manager, caseId: c.id, expectedNet: s.netPayable }))).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
    await expect(
      tx((t) => approveSettlement(t, { actor: owner, caseId: c.id, expectedNet: D(s.netPayable).plus(1), today: '2026-03-02' })),
    ).rejects.toMatchObject({ code: 'STALE_SUMMARY' })
    const approved = await tx((t) => approveSettlement(t, { actor: owner, caseId: c.id, expectedNet: s.netPayable, today: '2026-03-02' }))
    expect(approved.netAmount.toFixed(2)).toBe(D(s.netPayable).toFixed(2))

    expect((await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(LoanStatus.COMPLETED)
    const plan = await prisma.savings.findUniqueOrThrow({ where: { id: savings.id } })
    expect(plan.status).toBe(SavingsStatus.WITHDRAWN)
    expect(plan.withdrawalKind).toBe(SavingsWithdrawalKind.SETTLEMENT)
    expect((await getWalletSummary(m.id)).totalBalance.toFixed(2)).toBe('0.00')
    expect((await ledgerBalance(LedgerAccountType.SAVINGS_PRINCIPAL_LIABILITY, { accountRefId: savings.id })).toFixed(2)).toBe('0.00')
    expect((await ledgerBalance(LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, { accountRefId: c.id })).toFixed(2)).toBe(D(s.netPayable).toFixed(2))
    // No interest after the event date stays active.
    expect(
      await prisma.savingsInterestAccrual.count({ where: { reversedAt: null, accrualDate: { gt: parseDateOnly('2026-02-25') }, lot: { savingsId: savings.id } } }),
    ).toBe(0)

    // Closing is refused while the payable is not paid out.
    await expect(tx((t) => closeSettlementCase(t, { actor: manager, caseId: c.id }))).rejects.toMatchObject({ code: 'SETTLEMENT_NOT_RESOLVED' })

    // Payees: bank-verified, name must match, shares must total 100%.
    const addPayee = (name: string, accountNumber: string, percentage: string, nextOfKinId: string | null = null) =>
      addSettlementPayee(
        { actor: manager, caseId: c.id, name, relationship: Relationship.CHILD, nextOfKinId, bankCode: '058', accountNumber, percentage },
        { bank: fakeBank },
      )
    await expect(addPayee('Ada Obi', '0123456789', '50')).rejects.toMatchObject({ code: 'ACCOUNT_NAME_MISMATCH' })
    const p1 = await addPayee('Ada Obi', '0123456781', '60', nok.id)
    const p2 = await addPayee('Chidi Obi', '0123456782', '30')
    await expect(tx((t) => startSettlementPayouts(t, { actor: manager, caseId: c.id, today: '2026-03-02' }))).rejects.toMatchObject({
      code: 'PAYEE_PERCENTAGES_INVALID',
    })
    const extra = await addPayee('Chidi Obi', '0123456782', '15')
    await tx((t) => removeSettlementPayee(t, { actor: manager, payeeId: extra.id, reason: 'Duplicate entry' }))
    const p3 = await addPayee('Chidi Obi', '0123456782', '10')
    await tx((t) => startSettlementPayouts(t, { actor: manager, caseId: c.id, today: '2026-03-02' }))

    const payees = await prisma.settlementPayee.findMany({
      where: { settlementCaseId: c.id, status: { not: SettlementPayeeStatus.REMOVED } },
      include: { disbursement: true },
      orderBy: { createdAt: 'asc' },
    })
    expect(payees.map((p) => p.id)).toEqual([p1.id, p2.id, p3.id])
    const sumParts = payees.reduce((x, p) => x.plus(p.amount!), D(0))
    expect(sumParts.toFixed(2)).toBe(D(s.netPayable).toFixed(2))
    expect(payees.every((p) => p.disbursement?.status === DisbursementStatus.APPROVED && p.disbursement.bankAccountId === null)).toBe(true)

    // Approval is stamped with the real clock, so payouts are dated today.
    const payDay = lagosToday()
    // Recording a payout: evidence, reference and date required; the approver cannot also pay (dual control).
    await expect(
      tx((t) => recordSettlementPayeePaid(t, { actor: manager, payeeId: p1.id, valueDate: payDay, bankReference: 'TRF-1', evidenceFileId: '', today: payDay })),
    ).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
    await expect(
      tx((t) => recordSettlementPayeePaid(t, { actor: manager, payeeId: p1.id, valueDate: '2026-03-01', bankReference: 'TRF-1', evidenceFileId: certFile.id, today: payDay })),
    ).rejects.toMatchObject({ code: 'INVALID_DATE' })
    const ownerEvidence = await storedFile(OWNER_ID)
    await expect(
      tx((t) => recordSettlementPayeePaid(t, { actor: owner, payeeId: p1.id, valueDate: payDay, bankReference: 'TRF-1', evidenceFileId: ownerEvidence.id, today: payDay })),
    ).rejects.toMatchObject({ code: 'DUAL_CONTROL_REQUIRED' })

    for (const [i, p] of payees.entries()) {
      const ev = await storedFile(manager.id)
      await tx((t) =>
        recordSettlementPayeePaid(t, { actor: manager, payeeId: p.id, valueDate: payDay, bankReference: `TRF-${i}`, evidenceFileId: ev.id, today: payDay }),
      )
    }
    const ev2 = await storedFile(manager.id)
    await expect(
      tx((t) => recordSettlementPayeePaid(t, { actor: manager, payeeId: p1.id, valueDate: payDay, bankReference: 'TRF-X', evidenceFileId: ev2.id, today: payDay })),
    ).rejects.toMatchObject({ code: 'STALE_STATE' })
    for (const p of payees) {
      const entries = await prisma.journalEntry.findMany({ where: { idempotencyKey: `settlement-payout:${p.id}` }, include: { lines: true } })
      expect(entries).toHaveLength(1)
      const dr = entries[0].lines.reduce((x, l) => x.plus(l.debit), D(0))
      const cr = entries[0].lines.reduce((x, l) => x.plus(l.credit), D(0))
      expect(dr.toFixed(2)).toBe(cr.toFixed(2))
    }
    expect((await ledgerBalance(LedgerAccountType.MEMBER_SETTLEMENT_PAYABLE, { accountRefId: c.id })).toFixed(2)).toBe('0.00')
    expect(await prisma.settlementDocument.count({ where: { settlementCaseId: c.id, kind: SettlementDocumentKind.PAYOUT_EVIDENCE } })).toBe(3)

    // Close; the account stays deactivated and cannot be reactivated through a new product.
    await tx((t) => closeSettlementCase(t, { actor: manager, caseId: c.id, note: 'All paid' }))
    expect((await prisma.memberSettlementCase.findUniqueOrThrow({ where: { id: c.id } })).status).toBe(SettlementCaseStatus.CLOSED)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: m.id } })).isActive).toBe(false)
    await expect(assertNoSettlementCase(prisma, m.id)).rejects.toMatchObject({ code: 'MEMBER_IN_SETTLEMENT' })

    // The case view masks payee accounts and logs the next-of-kin view.
    signInAs(manager.id, UserRole.ADMIN)
    const view = await getSettlementCaseQuery(c.id)
    expect(view.success).toBe(true)
    if (view.success) {
      expect(view.data.payees.every((p) => !p.accountNumberMasked.includes('0123456781'))).toBe(true)
      expect(view.data.nextOfKin?.accountNumberMasked).not.toBe('0123456781')
      expect(view.data.contactLogs).toHaveLength(1)
    }
  })

  it('blocks approval while the member still guarantees another member', async () => {
    const m = await createUser('guarantor_blocked')
    await createSavings(m.id, 100000)
    const borrower = await createUser('their_borrower')
    await createLoan(borrower.id, m.id, 50000)
    const c = await open(m.id, '2026-11-20', '2026-12-01', SettlementCaseType.EXIT)
    await tx((t) => computeSettlement(t, { actor: manager, caseId: c.id, today: '2026-12-01' }))
    const s = (await prisma.memberSettlementCase.findUniqueOrThrow({ where: { id: c.id } })).summary as unknown as SettlementSummary
    expect(s.guaranteesGiven).toHaveLength(1)
    expect(s.blockers.length).toBeGreaterThan(0)
    await expect(tx((t) => approveSettlement(t, { actor: owner, caseId: c.id, expectedNet: s.netPayable, today: '2026-12-01' }))).rejects.toMatchObject({
      code: 'SETTLEMENT_BLOCKED',
    })
  })

  it('a shortfall stays owed: recovering it from the guarantor needs the OWNER', async () => {
    const borrower = await createUser('short_borrower')
    const guarantor = await createUser('short_guarantor')
    await createSavings(guarantor.id, 80000)
    const { inst1 } = await createLoan(borrower.id, guarantor.id, 50000)

    await runRecoveryCasesJob({ asOf: '2026-02-25', notify: vi.fn() as never })
    let rc = await prisma.recoveryCase.findFirstOrThrow({ where: { obligationId: inst1.id } })
    await issueFinalNotice({ caseId: rc.id, staff: outsider, today: '2026-02-25' })
    await runRecoveryCasesJob({ asOf: '2026-03-05', notify: vi.fn() as never })
    rc = await prisma.recoveryCase.findFirstOrThrow({ where: { obligationId: inst1.id } })

    await open(borrower.id, '2026-02-28', '2026-03-06')

    await expect(
      executeRecovery({ caseId: rc.id, staff: executor, attemptNumber: 1, confirmGuarantorStage: true, today: '2026-03-06' }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_GUARANTOR_OWNER_ONLY' })
    const res = await executeRecovery({ caseId: rc.id, staff: owner, attemptNumber: 1, confirmGuarantorStage: true, today: '2026-03-06' })
    expect(res.total.gt(0)).toBe(true)
  })

  it('actions: SETTLEMENTS_MANAGE + step-up to open; OWNER + step-up to approve and cancel', async () => {
    const m = await createUser('actions')
    signInAs(m.id, UserRole.USER)
    expect(await openSettlementCaseAction({ memberId: m.id, type: 'DECEASED', eventDate: '2026-11-20', reason: 'Informed' })).toMatchObject({
      success: false,
    })
    signInAs(outsider.id, UserRole.ADMIN)
    expect(await openSettlementCaseAction({ memberId: m.id, type: 'DECEASED', eventDate: '2026-11-20', reason: 'Informed' })).toMatchObject({
      success: false,
      code: 'FORBIDDEN',
    })
    const plain = await newSession(manager.id, false)
    signInAs(manager.id, UserRole.ADMIN, plain.id)
    expect(await openSettlementCaseAction({ memberId: m.id, type: 'DECEASED', eventDate: '2026-11-20', reason: 'Informed' })).toMatchObject({
      success: false,
      code: 'STEP_UP_REQUIRED',
    })
    const stepped = await newSession(manager.id, true)
    signInAs(manager.id, UserRole.ADMIN, stepped.id)
    const opened = await openSettlementCaseAction({ memberId: m.id, type: 'DECEASED', eventDate: '2026-11-20', reason: 'Informed' })
    expect(opened.success).toBe(true)
    const caseId = opened.success ? opened.data.id : ''

    expect(await approveSettlementAction({ caseId, expectedNet: '0' })).toMatchObject({ success: false, code: 'FORBIDDEN' })
    expect(await cancelSettlementCaseAction({ caseId, reason: 'Opened in error' })).toMatchObject({ success: false, code: 'FORBIDDEN' })
    expect((await prisma.memberSettlementCase.findUniqueOrThrow({ where: { id: caseId } })).status).toBe(SettlementCaseStatus.OPEN)
  })

  it('authorization matrix: members and staff without SETTLEMENTS_MANAGE are refused every settlement action and query', async () => {
    const member = await createUser('matrix_member')
    const target = await createUser('matrix_target')
    const c = await open(target.id, '2026-11-20', '2026-12-01')
    const fd = () => {
      const f = new FormData()
      f.set('caseId', c.id)
      f.set('payeeId', c.id)
      f.set('kind', 'OTHER')
      f.set('valueDate', '2026-12-01')
      f.set('bankReference', 'REF-1')
      return f
    }
    const calls: Array<[string, () => Promise<{ success: boolean; code?: string }>]> = [
      ['open', () => settlementActions.openSettlementCaseAction({ memberId: member.id, type: 'DECEASED', eventDate: '2026-11-20', reason: 'x x x' })],
      ['awaiting', () => settlementActions.markAwaitingClaimAction({ caseId: c.id })],
      ['compute', () => settlementActions.computeSettlementAction({ caseId: c.id })],
      ['approve', () => settlementActions.approveSettlementAction({ caseId: c.id, expectedNet: '0' })],
      ['cancel', () => settlementActions.cancelSettlementCaseAction({ caseId: c.id, reason: 'Opened in error' })],
      [
        'contact',
        () =>
          settlementActions.addSettlementContactAction({
            caseId: c.id,
            contactedOn: '2026-12-01',
            method: 'PHONE',
            contactPerson: 'Someone',
            summary: 'Called the family',
          }),
      ],
      ['document', () => settlementActions.uploadSettlementDocumentAction(fd())],
      [
        'payee',
        () =>
          settlementActions.addSettlementPayeeAction({
            caseId: c.id,
            name: 'Ada Obi',
            relationship: 'CHILD',
            bankCode: '058',
            accountNumber: '0123456781',
            percentage: '100',
          }),
      ],
      ['removePayee', () => settlementActions.removeSettlementPayeeAction({ caseId: c.id, payeeId: c.id, reason: 'No reason' })],
      ['startPayouts', () => settlementActions.startSettlementPayoutsAction({ caseId: c.id })],
      ['recordPaid', () => settlementActions.recordSettlementPayeePaidAction(fd())],
      ['close', () => settlementActions.closeSettlementCaseAction({ caseId: c.id })],
      ['search', () => settlementActions.searchMembersForSettlementAction('P311')],
      ['banks', () => settlementActions.listSettlementBanksAction()],
      ['list', () => listSettlementCasesQuery({ filter: 'ALL' })],
      ['view', () => getSettlementCaseQuery(c.id)],
    ]
    for (const [who, id, role] of [
      ['member', member.id, UserRole.USER],
      ['outsider', outsider.id, UserRole.ADMIN],
    ] as const) {
      signInAs(id, role)
      for (const [name, call] of calls) {
        const res = await call()
        expect({ who, name, success: res.success, code: res.code }).toMatchObject({
          who,
          name,
          success: false,
          code: expect.stringMatching(/FORBIDDEN|UNAUTHORI[SZ]ED|ACCESS_DENIED|PERMISSION/),
        })
      }
    }
    mockSessionHolder.session = null
    for (const [, call] of calls) expect((await call()).success).toBe(false)
    const after = await prisma.memberSettlementCase.findUniqueOrThrow({ where: { id: c.id } })
    expect(after.status).toBe(SettlementCaseStatus.OPEN)
    expect(await prisma.settlementPayee.count({ where: { settlementCaseId: c.id } })).toBe(0)
    expect(await prisma.settlementContactLog.count({ where: { settlementCaseId: c.id } })).toBe(0)
  })
})
