import { findSettlementCaseForMember } from '@/lib/services/settlement-freeze'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  DisbursementPurpose,
  DisbursementStatus,
  EAjoMemberStatus,
  LoanStatus,
  PaymentPeriodStatus,
  UserRole,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { roundMoney } from '@/lib/domain/money'
import { formatDateOnly, lagosToday, parseDateOnly, toLagosDateString } from '@/lib/domain/dates'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { formatSequentialNumber, nextSequenceAfter } from '@/lib/domain/payment-reference'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { lockSequence } from '@/lib/db/sequence'
import { enforceDualControl, type StaffActor } from '@/lib/authz/guards'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { postWalletWithdrawal, resolveRepostKey } from '@/lib/services/ledger.service'
import { getLoanAllocationPeriods } from '@/lib/services/loans.service'
import { getEAjoPeriodOutstanding } from '@/lib/services/schedules.service'
import {
  getSocietySetting,
  getSocietySettingInTx,
} from '@/lib/services/society-settings.service'
import {
  evaluateBankAccountNamePolicy,
  normaliseBankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import { applyWalletInTx, getWalletSummary } from '@/lib/services/wallet.service'
import { enqueueWalletWithdrawalNotice } from '@/lib/services/withdrawal-notifications'

/*
 * Wallet withdrawal flow (PR P3-08, §2.11, D-12, A-15, A-19).
 *
 *   REQUESTED ──approve──▶ APPROVED ──record paid──▶ PAID
 *       │  │                   │  │
 *       │  └─reject─┐   ┌─reject┘  └─mark failed──▶ FAILED
 *       │           ▼   ▼
 *       │         REJECTED
 *       └─member cancels──▶ CANCELLED
 *
 * A REQUESTED or APPROVED withdrawal *holds* its amount: `getWalletHolds` subtracts it from the
 * member's available wallet, so it cannot be applied to an obligation or withdrawn twice. Every
 * status change runs under `lockMembers` — the same lock wallet application takes — and uses the
 * conditional `transition()`. Only "record paid" touches the journal
 * (Dr MEMBER_WALLET_LIABILITY / Cr COOPERATIVE_CASH, idempotent per withdrawal); REJECTED,
 * CANCELLED and FAILED simply stop holding the amount.
 */

type Tx = Prisma.TransactionClient

const HOLDING_STATUSES: WalletWithdrawalStatus[] = [
  WalletWithdrawalStatus.REQUESTED,
  WalletWithdrawalStatus.APPROVED,
]

const MIN_REASON_LENGTH = 5

export interface OverdueObligation {
  targetType: 'LOAN' | 'EAJO'
  targetId: string
  periodId: string
  dueDate: string
  outstanding: Prisma.Decimal
}

/**
 * Loan instalments and e-ajo contributions whose due date is before `today` and that still have
 * something outstanding (principal/interest/contribution or assessed penalty, net of P3-06B write-offs).
 *
 * OQ-25 (owner-confirmed): a pending receipt (review shield) does not clear an overdue obligation for
 * withdrawal purposes, and missed regular-savings periods are not debts (they only forfeit
 * interest), so they do not block a withdrawal.
 */
export async function findOverdueObligations(
  tx: Tx,
  memberId: string,
  today: string = lagosToday(),
): Promise<OverdueObligation[]> {
  const result: OverdueObligation[] = []

  const loans = await tx.loan.findMany({
    where: {
      userId: memberId,
      status: { in: [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE] },
    },
    select: { id: true },
  })
  for (const loan of loans) {
    const items = await getLoanAllocationPeriods(tx, { memberId, loanId: loan.id })
    for (const item of items) {
      const due = formatDateOnly(item.dueDate)
      const outstanding = roundMoney(item.penaltyDue + item.interestDue + item.principalDue)
      if (due < today && outstanding.gt(0)) {
        result.push({ targetType: 'LOAN', targetId: loan.id, periodId: item.periodId, dueDate: due, outstanding })
      }
    }
  }

  const periods = await tx.eAjoContributionPeriod.findMany({
    where: {
      status: { not: PaymentPeriodStatus.COMPLETED },
      dueDate: { lt: parseDateOnly(today) },
      eajoMember: { userId: memberId, status: EAjoMemberStatus.ACTIVE },
    },
    orderBy: { dueDate: 'asc' },
  })
  for (const p of periods) {
    // P3-06B: written-off contributions are not owed any more
    const outstanding = roundMoney(getEAjoPeriodOutstanding(p).totalOutstanding)
    if (outstanding.gt(0)) {
      result.push({
        targetType: 'EAJO',
        targetId: p.eajoMemberId,
        periodId: p.id,
        dueDate: formatDateOnly(p.dueDate),
        outstanding,
      })
    }
  }

  return result
}

/**
 * True when the member has a death/exit settlement case that is not cancelled (P3-11). Opening a
 * case also rejects the member's open withdrawals, so this mainly guards against races.
 */
export async function hasOpenSettlementCase(tx: Tx, memberId: string): Promise<boolean> {
  return (await findSettlementCaseForMember(tx, memberId)) !== null
}

async function loadMember(tx: Tx, memberId: string) {
  const member = await tx.user.findUnique({
    where: { id: memberId },
    select: { id: true, name: true, role: true, isActive: true },
  })
  if (!member) throw new AppError('NOT_FOUND', 'Member not found.', { statusCode: 404 })
  if (member.role !== UserRole.USER) {
    throw new AppError('STAFF_CANNOT_BE_MEMBER', 'Staff accounts have no wallet.', { statusCode: 403 })
  }
  return member
}

function overdueError(items: OverdueObligation[], staff = false) {
  const total = items.reduce((s, i) => s.plus(i.outstanding), new Prisma.Decimal(0))
  return new AppError(
    'OVERDUE_OBLIGATIONS',
    staff
      ? `The member has ${items.length} overdue payment(s) totalling ₦${roundMoney(total).toFixed(2)}. Reject the withdrawal instead so the wallet can pay them.`
      : `You have ${items.length} overdue payment(s) totalling ₦${roundMoney(total).toFixed(2)}. Clear them before withdrawing from your wallet.`,
    { statusCode: 422 },
  )
}

function parseAmount(amount: Prisma.Decimal | number | string): Prisma.Decimal {
  let d: Prisma.Decimal
  try {
    d = new Prisma.Decimal(amount)
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Enter a valid amount.', {
      statusCode: 422,
      fieldErrors: { amount: ['Invalid amount'] },
    })
  }
  if (!d.isFinite() || d.decimalPlaces() > 2) {
    throw new AppError('VALIDATION_ERROR', 'Enter an amount in naira and kobo (at most 2 decimal places).', {
      statusCode: 422,
      fieldErrors: { amount: ['At most 2 decimal places'] },
    })
  }
  if (d.lte(0)) {
    throw new AppError('VALIDATION_ERROR', 'Withdrawal amount must be greater than zero.', {
      statusCode: 422,
      fieldErrors: { amount: ['Must be greater than zero'] },
    })
  }
  return roundMoney(d)
}

function requireReason(reason: string | null | undefined): string {
  const r = reason?.trim() ?? ''
  if (r.length < MIN_REASON_LENGTH) {
    throw new AppError('REASON_REQUIRED', 'Give a reason the member can understand.', {
      statusCode: 422,
      fieldErrors: { reason: [`At least ${MIN_REASON_LENGTH} characters`] },
    })
  }
  return r
}

async function loadWithdrawal(tx: Tx, withdrawalId: string) {
  const w = await tx.walletWithdrawal.findUnique({ where: { id: withdrawalId } })
  if (!w) throw new AppError('NOT_FOUND', 'Withdrawal request not found.', { statusCode: 404 })
  return w
}

/** Locks the withdrawal's member, then re-reads the withdrawal under the lock. */
async function loadLocked(tx: Tx, withdrawalId: string) {
  const first = await loadWithdrawal(tx, withdrawalId)
  await lockMembers(tx, [first.memberId])
  return loadWithdrawal(tx, withdrawalId)
}

export interface RequestWalletWithdrawalParams {
  memberId: string
  amount: Prisma.Decimal | number | string
  /** Defaults to the member's primary verified account. */
  bankAccountId?: string | null
  idempotencyKey: string
  today?: string
}

/**
 * Member requests a wallet withdrawal (A-15). Step-up is enforced by the server action.
 * Runs automatic wallet application first, then refuses when anything is still overdue, when the
 * member has an open settlement case, below the configured minimum or above `availableWallet`.
 * The request holds the amount immediately.
 */
export async function requestWalletWithdrawal(tx: Tx, params: RequestWalletWithdrawalParams) {
  const today = params.today ?? lagosToday()
  const amount = parseAmount(params.amount)
  if (!params.idempotencyKey?.trim()) {
    throw new AppError('VALIDATION_ERROR', 'Missing request key.', { statusCode: 422 })
  }

  await lockMembers(tx, [params.memberId])

  const existing = await tx.walletWithdrawal.findUnique({ where: { idempotencyKey: params.idempotencyKey } })
  if (existing) {
    if (existing.memberId !== params.memberId || !existing.amount.eq(amount)) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'This request was already used for a different withdrawal.', {
        statusCode: 409,
      })
    }
    return existing
  }

  const member = await loadMember(tx, params.memberId)
  if (!member.isActive) {
    throw new AppError('ACCOUNT_INACTIVE', 'Your account is not active. Contact the cooperative.', { statusCode: 403 })
  }
  if (await hasOpenSettlementCase(tx, params.memberId)) {
    throw new AppError('SETTLEMENT_CASE_OPEN', 'Wallet withdrawals are paused while a settlement case is open.', {
      statusCode: 409,
    })
  }

  // ASSUMPTION A-15: configurable minimum (default ₦1,000)
  const minimum = roundMoney(await getSocietySetting('minWalletWithdrawal'))
  if (amount.lt(minimum)) {
    throw new AppError('BELOW_MINIMUM_WITHDRAWAL', `The minimum withdrawal is ₦${minimum.toFixed(2)}.`, {
      statusCode: 422,
      fieldErrors: { amount: [`Minimum ₦${minimum.toFixed(2)}`] },
    })
  }

  // §2.11: due obligations are paid from the wallet first; whatever is still overdue blocks the request.
  await applyWalletInTx(tx, { memberId: params.memberId, mode: 'AUTO', asOf: today, actorId: params.memberId })
  const overdue = await findOverdueObligations(tx, params.memberId, today)
  if (overdue.length > 0) throw overdueError(overdue)

  const bankAccount = params.bankAccountId
    ? await tx.bankAccount.findFirst({ where: { id: params.bankAccountId, userId: params.memberId } })
    : await tx.bankAccount.findFirst({
        where: { userId: params.memberId, isVerified: true },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      })
  if (!bankAccount) {
    throw new AppError('NO_VERIFIED_BANK_ACCOUNT', 'Add and verify a bank account before withdrawing.', {
      statusCode: 422,
      fieldErrors: { bankAccountId: ['Choose a verified bank account'] },
    })
  }
  if (!bankAccount.isVerified) {
    throw new AppError('BANK_ACCOUNT_NOT_VERIFIED', 'Withdrawals can only be paid to a verified bank account.', {
      statusCode: 422,
      fieldErrors: { bankAccountId: ['Not verified'] },
    })
  }

  // UF-09: bank account must satisfy live bankNamePolicy (or carry a staff override).
  const bankNamePolicy = normaliseBankNamePolicy(await getSocietySettingInTx(tx, 'bankNamePolicy'))
  const policyCheck = evaluateBankAccountNamePolicy(member.name, bankAccount, bankNamePolicy)
  if (!policyCheck.compliant) {
    throw new AppError(
      'BANK_NAME_POLICY_MISMATCH',
      'This bank account does not match your registered name under the society’s bank name policy. Update your bank account or make a matching account primary before withdrawing.',
      {
        statusCode: 422,
        fieldErrors: { bankAccountId: ['Account name does not match current policy'] },
      },
    )
  }

  const wallet = await getWalletSummary(params.memberId, tx)
  if (amount.gt(wallet.availableBalance)) {
    throw new AppError(
      'INSUFFICIENT_WALLET_BALANCE',
      `Insufficient available wallet balance. Available: ₦${wallet.availableBalance.toFixed(2)}.`,
      { statusCode: 422, fieldErrors: { amount: [`At most ₦${wallet.availableBalance.toFixed(2)}`] } },
    )
  }

  await lockSequence(tx, 'WTH')
  const last = await tx.walletWithdrawal.findFirst({
    where: { withdrawalNumber: { startsWith: 'WTH-' } },
    orderBy: { withdrawalNumber: 'desc' },
    select: { withdrawalNumber: true },
  })
  const withdrawalNumber = formatSequentialNumber('WTH', nextSequenceAfter(last?.withdrawalNumber))

  const withdrawal = await tx.walletWithdrawal.create({
    data: {
      withdrawalNumber,
      memberId: params.memberId,
      amount,
      bankAccountId: bankAccount.id,
      bankName: bankAccount.bankName,
      bankCode: bankAccount.bankCode,
      accountNumber: bankAccount.accountNumber,
      accountName: bankAccount.accountName,
      status: WalletWithdrawalStatus.REQUESTED,
      idempotencyKey: params.idempotencyKey,
    },
  })

  await recordAuditEvent(
    {
      actorId: params.memberId,
      actorRole: UserRole.USER,
      affectedUserId: params.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_REQUESTED,
      entityType: 'WalletWithdrawal',
      entityId: withdrawal.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        withdrawalNumber,
        amount: amount.toFixed(2),
        bankName: bankAccount.bankName,
        accountNumber: maskAccountNumber(bankAccount.accountNumber),
        availableBefore: wallet.availableBalance.toFixed(2),
        // UF-09 disputes record: policy in force and match result (no full account number)
        bankNamePolicy: policyCheck.policy,
        bankNameMatch: policyCheck.isMatch,
        bankNamePolicyOverridden: policyCheck.overridden,
        bankNameSimilarityScore: policyCheck.similarityScore,
      },
    },
    tx,
  )
  await enqueueWalletWithdrawalNotice(tx, withdrawal, 'REQUESTED')

  return withdrawal
}

/** The member cancels their own request while it is still REQUESTED; the hold is released. */
export async function cancelWalletWithdrawal(tx: Tx, params: { withdrawalId: string; memberId: string }) {
  const w = await loadLocked(tx, params.withdrawalId)
  if (w.memberId !== params.memberId) {
    throw new AppError('NOT_FOUND', 'Withdrawal request not found.', { statusCode: 404 })
  }
  if (w.status === WalletWithdrawalStatus.CANCELLED) return w
  if (w.status !== WalletWithdrawalStatus.REQUESTED) {
    throw new AppError(
      'STALE_STATE',
      w.status === WalletWithdrawalStatus.APPROVED
        ? 'This withdrawal is already approved for payment and can no longer be cancelled. Contact the cooperative.'
        : `This withdrawal is ${w.status.toLowerCase()} and can no longer be cancelled.`,
      { statusCode: 409 },
    )
  }
  await transition(tx.walletWithdrawal, w.id, WalletWithdrawalStatus.REQUESTED, {
    status: WalletWithdrawalStatus.CANCELLED,
    cancelledAt: new Date(),
  })
  await recordAuditEvent(
    {
      actorId: params.memberId,
      actorRole: UserRole.USER,
      affectedUserId: params.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_CANCELLED,
      entityType: 'WalletWithdrawal',
      entityId: w.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: { withdrawalNumber: w.withdrawalNumber, amount: w.amount.toFixed(2) },
    },
    tx,
  )
  return loadWithdrawal(tx, w.id)
}

/**
 * Staff with WALLET_WITHDRAWALS_REVIEW approve a REQUESTED withdrawal. The member must still have
 * nothing overdue, the snapshotted bank account must pass the live `bankNamePolicy` (UF-09, no
 * grace period), and the wallet must still cover every hold. Creates the APPROVED WALLET_WITHDRAWAL
 * disbursement to the snapshotted account; it is paid only through `recordWalletWithdrawalPaid`
 * (already-approved withdrawals are still paid to the account they were approved with).
 */
export async function approveWalletWithdrawal(
  tx: Tx,
  params: { withdrawalId: string; actor: StaffActor; today?: string },
) {
  const today = params.today ?? lagosToday()
  const w = await loadLocked(tx, params.withdrawalId)
  if (w.status === WalletWithdrawalStatus.APPROVED && w.approvedById === params.actor.id) {
    return { withdrawal: w, isReplay: true }
  }
  if (w.status !== WalletWithdrawalStatus.REQUESTED) {
    throw new AppError('STALE_STATE', `This withdrawal is ${w.status.toLowerCase()} and cannot be approved.`, {
      statusCode: 409,
    })
  }

  const member = await loadMember(tx, w.memberId)
  if (!member.isActive) {
    throw new AppError('ACCOUNT_INACTIVE', "The member's account is not active. Reject the withdrawal.", {
      statusCode: 409,
    })
  }
  if (await hasOpenSettlementCase(tx, w.memberId)) {
    throw new AppError('SETTLEMENT_CASE_OPEN', 'The member has an open settlement case. Reject the withdrawal.', {
      statusCode: 409,
    })
  }
  // OQ-25 (owner-confirmed): an obligation that became overdue after the request also blocks approval.
  const overdue = await findOverdueObligations(tx, w.memberId, today)
  if (overdue.length > 0) throw overdueError(overdue, true)

  // UF-09 (owner decision 2026-12-08): requested but not yet approved withdrawals are checked
  // against the live bankNamePolicy at approval time (no grace period).
  const bankNamePolicy = normaliseBankNamePolicy(await getSocietySettingInTx(tx, 'bankNamePolicy'))
  const linkedAccount = w.bankAccountId
    ? await tx.bankAccount.findUnique({
        where: { id: w.bankAccountId },
        select: { nameCheckOverrideAt: true },
      })
    : null
  const policyCheck = evaluateBankAccountNamePolicy(
    member.name,
    { accountName: w.accountName, nameCheckOverrideAt: linkedAccount?.nameCheckOverrideAt ?? null },
    bankNamePolicy,
  )
  if (!policyCheck.compliant) {
    throw new AppError(
      'BANK_NAME_POLICY_MISMATCH',
      `The withdrawal bank account (${w.accountName}) does not match the member’s registered name under the current ${bankNamePolicy.toLowerCase()} bank name policy. Reject this withdrawal so the member can update their bank account, or record a staff override first.`,
      { statusCode: 422 },
    )
  }

  const wallet = await getWalletSummary(w.memberId, tx)
  if (wallet.availableBalance.lt(0)) {
    // Holds exceed the ledger balance (e.g. a reversal after the request): never pay out more than the wallet holds.
    throw new AppError(
      'WALLET_SHORTFALL',
      `The wallet balance (₦${wallet.totalBalance.toFixed(2)}) no longer covers the held withdrawals (₦${wallet.heldBalance.toFixed(2)}). Reject this withdrawal.`,
      { statusCode: 409 },
    )
  }

  await lockSequence(tx, 'DSB') // shared with loan, savings and e-ajo disbursements
  const lastDisbursement = await tx.disbursement.findFirst({
    orderBy: { disbursementNumber: 'desc' },
    select: { disbursementNumber: true },
  })
  const disbursement = await tx.disbursement.create({
    data: {
      disbursementNumber: formatSequentialNumber('DSB', nextSequenceAfter(lastDisbursement?.disbursementNumber)),
      recipientUserId: w.memberId,
      purpose: DisbursementPurpose.WALLET_WITHDRAWAL,
      amount: w.amount,
      bankAccountId: w.bankAccountId,
      valueDate: parseDateOnly(today),
      status: DisbursementStatus.APPROVED,
      requestedById: w.memberId,
      approvedById: params.actor.id,
      idempotencyKey: `wallet-withdrawal:${w.id}`,
    },
  })

  await transition(tx.walletWithdrawal, w.id, WalletWithdrawalStatus.REQUESTED, {
    status: WalletWithdrawalStatus.APPROVED,
    approvedById: params.actor.id,
    approvedAt: new Date(),
    disbursementId: disbursement.id,
  })

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: w.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_APPROVED,
      entityType: 'WalletWithdrawal',
      entityId: w.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        withdrawalNumber: w.withdrawalNumber,
        amount: w.amount.toFixed(2),
        disbursementId: disbursement.id,
        disbursementNumber: disbursement.disbursementNumber,
        bankNamePolicy: policyCheck.policy,
        bankNameMatch: policyCheck.isMatch,
        bankNamePolicyOverridden: policyCheck.overridden,
      },
    },
    tx,
  )
  await enqueueWalletWithdrawalNotice(tx, w, 'APPROVED', { actorId: params.actor.id })

  return { withdrawal: await loadWithdrawal(tx, w.id), isReplay: false }
}

export interface RecordWalletWithdrawalPaidParams {
  withdrawalId: string
  actor: StaffActor
  valueDate: string | Date
  bankReference: string
  evidenceFileId: string
  today?: string
}

/**
 * Records the offline transfer of an APPROVED withdrawal to the snapshotted account, under dual
 * control with the approver (A-19). Posts Dr MEMBER_WALLET_LIABILITY / Cr COOPERATIVE_CASH exactly
 * once (journal key `wallet-withdrawal-paid:{id}`); the hold ends in the same transaction, so the
 * available wallet does not move.
 *
 * UF-09 (owner decision 2026-12-08): already-approved payouts are still paid to the snapshotted
 * account they were approved with even if `bankNamePolicy` was tightened afterwards.
 */
export async function recordWalletWithdrawalPaid(tx: Tx, params: RecordWalletWithdrawalPaidParams) {
  const today = params.today ?? lagosToday()
  const bankReference = params.bankReference?.trim()
  if (!bankReference) {
    throw new AppError('BANK_REFERENCE_REQUIRED', 'Enter the bank transfer reference.', {
      statusCode: 422,
      fieldErrors: { bankReference: ['Required'] },
    })
  }
  if (!params.evidenceFileId) {
    throw new AppError('EVIDENCE_REQUIRED', 'Upload the transfer evidence.', {
      statusCode: 422,
      fieldErrors: { evidence: ['Required'] },
    })
  }
  if (!params.valueDate) {
    throw new AppError('VALUE_DATE_REQUIRED', 'Enter the date the transfer was made.', {
      statusCode: 422,
      fieldErrors: { valueDate: ['Required'] },
    })
  }

  const w = await loadLocked(tx, params.withdrawalId)
  if (w.status === WalletWithdrawalStatus.PAID) {
    return { withdrawal: w, journalEntryId: w.journalEntryId, isReplay: true, singleOperator: false }
  }
  if (w.status !== WalletWithdrawalStatus.APPROVED || !w.disbursementId) {
    throw new AppError(
      'STALE_STATE',
      `This withdrawal is ${w.status.toLowerCase()}; it must be approved before the payment is recorded.`,
      { statusCode: 409 },
    )
  }

  const dual = await enforceDualControl(
    {
      actor: params.actor,
      previousActorId: w.approvedById,
      requiredPermission: AdminPermission.WALLET_WITHDRAWALS_REVIEW,
    },
    tx as unknown as typeof prisma,
  )

  const valueDate = parseDateOnly(params.valueDate)
  const valueKey = formatDateOnly(valueDate)
  if (valueKey > today) {
    throw new AppError('INVALID_VALUE_DATE', 'The transfer date cannot be in the future.', {
      statusCode: 422,
      fieldErrors: { valueDate: ['Cannot be in the future'] },
    })
  }
  if (valueKey < toLagosDateString(w.requestedAt)) {
    throw new AppError('INVALID_VALUE_DATE', 'The transfer date cannot be before the request date.', {
      statusCode: 422,
      fieldErrors: { valueDate: ['Before the request date'] },
    })
  }

  const evidence = await tx.storedFile.findUnique({ where: { id: params.evidenceFileId } })
  if (!evidence || evidence.uploadedById !== params.actor.id || evidence.associatedId) {
    throw new AppError('EVIDENCE_INVALID', 'The evidence file was not found.', { statusCode: 422 })
  }

  const wallet = await getWalletSummary(w.memberId, tx)
  if (wallet.totalBalance.lt(w.amount)) {
    throw new AppError(
      'WALLET_SHORTFALL',
      `The wallet balance (₦${wallet.totalBalance.toFixed(2)}) no longer covers this withdrawal. Mark it as failed.`,
      { statusCode: 409 },
    )
  }

  const entry = await postWalletWithdrawal(tx, {
    amount: w.amount,
    memberId: w.memberId,
    withdrawalId: w.id,
    effectiveDate: valueDate,
    // P3-09: a payment reversed by a disbursement reversal is posted again under a new key
    idempotencyKey: await resolveRepostKey(tx, `wallet-withdrawal-paid:${w.id}`),
    postedById: params.actor.id,
    description: `Wallet withdrawal ${w.withdrawalNumber} paid`,
  })

  await transition(tx.disbursement, w.disbursementId, DisbursementStatus.APPROVED, {
    status: DisbursementStatus.PAID,
    disbursedById: params.actor.id,
    disbursedAt: new Date(),
    bankReference,
    valueDate,
    journalEntryId: entry.id,
  })

  await transition(tx.walletWithdrawal, w.id, WalletWithdrawalStatus.APPROVED, {
    status: WalletWithdrawalStatus.PAID,
    paidById: params.actor.id,
    paidAt: new Date(),
    valueDate,
    bankReference,
    evidenceFileId: evidence.id,
    journalEntryId: entry.id,
  })

  await tx.storedFile.update({
    where: { id: evidence.id },
    data: { associatedType: 'WALLET_WITHDRAWAL', associatedId: w.id, ownerUserId: w.memberId },
  })

  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: w.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_PAID,
      entityType: 'WalletWithdrawal',
      entityId: w.id,
      outcome: AuditOutcome.SUCCESS,
      isSingleOperator: dual.singleOperator,
      metadata: {
        withdrawalNumber: w.withdrawalNumber,
        amount: w.amount.toFixed(2),
        valueDate: valueKey,
        bankReference,
        accountNumber: maskAccountNumber(w.accountNumber),
        disbursementId: w.disbursementId,
        journalEntryId: entry.id,
      },
    },
    tx,
  )
  await enqueueWalletWithdrawalNotice(tx, w, 'PAID', { actorId: params.actor.id, bankReference, valueDate: valueKey })

  return {
    withdrawal: await loadWithdrawal(tx, w.id),
    journalEntryId: entry.id,
    isReplay: false,
    singleOperator: dual.singleOperator,
  }
}

/**
 * Staff reject a REQUESTED or APPROVED (not yet paid) withdrawal with a reason. The hold is
 * released and an approved disbursement is cancelled.
 */
export async function rejectWalletWithdrawal(
  tx: Tx,
  params: { withdrawalId: string; actor: StaffActor; reason: string },
) {
  const reason = requireReason(params.reason)
  const w = await loadLocked(tx, params.withdrawalId)
  if (!HOLDING_STATUSES.includes(w.status)) {
    throw new AppError('STALE_STATE', `This withdrawal is ${w.status.toLowerCase()} and cannot be rejected.`, {
      statusCode: 409,
    })
  }
  if (w.disbursementId) {
    await transition(tx.disbursement, w.disbursementId, DisbursementStatus.APPROVED, {
      status: DisbursementStatus.CANCELLED,
      rejectionReason: reason,
    })
  }
  await transition(tx.walletWithdrawal, w.id, w.status, {
    status: WalletWithdrawalStatus.REJECTED,
    rejectionReason: reason,
    rejectedById: params.actor.id,
    rejectedAt: new Date(),
  })
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: w.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_REJECTED,
      entityType: 'WalletWithdrawal',
      entityId: w.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: { withdrawalNumber: w.withdrawalNumber, amount: w.amount.toFixed(2), fromStatus: w.status, reason },
    },
    tx,
  )
  await enqueueWalletWithdrawalNotice(tx, w, 'REJECTED', { actorId: params.actor.id, reason })
  return loadWithdrawal(tx, w.id)
}

/**
 * Staff record that the transfer of an APPROVED withdrawal failed (e.g. returned by the bank)
 * before it was recorded as paid. The hold is released; nothing was posted. A failure after
 * PAID is a disbursement reversal (P3-09).
 */
export async function markWalletWithdrawalFailed(
  tx: Tx,
  params: { withdrawalId: string; actor: StaffActor; reason: string },
) {
  const reason = requireReason(params.reason)
  const w = await loadLocked(tx, params.withdrawalId)
  if (w.status !== WalletWithdrawalStatus.APPROVED || !w.disbursementId) {
    throw new AppError('STALE_STATE', `This withdrawal is ${w.status.toLowerCase()}; only an approved, unpaid withdrawal can fail.`, {
      statusCode: 409,
    })
  }
  await transition(tx.disbursement, w.disbursementId, DisbursementStatus.APPROVED, {
    status: DisbursementStatus.FAILED,
    rejectionReason: reason,
  })
  await transition(tx.walletWithdrawal, w.id, WalletWithdrawalStatus.APPROVED, {
    status: WalletWithdrawalStatus.FAILED,
    failureReason: reason,
    failedById: params.actor.id,
    failedAt: new Date(),
  })
  await recordAuditEvent(
    {
      actorId: params.actor.id,
      actorRole: params.actor.role,
      affectedUserId: w.memberId,
      action: AuditAction.WALLET_WITHDRAWAL_FAILED,
      entityType: 'WalletWithdrawal',
      entityId: w.id,
      outcome: AuditOutcome.SUCCESS,
      metadata: { withdrawalNumber: w.withdrawalNumber, amount: w.amount.toFixed(2), reason },
    },
    tx,
  )
  await enqueueWalletWithdrawalNotice(tx, w, 'FAILED', { actorId: params.actor.id, reason })
  return loadWithdrawal(tx, w.id)
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getWithdrawalEligibility(memberId: string, today: string = lagosToday()) {
  const [wallet, minimum, overdue, settlementOpen, accounts, member, rawPolicy] = await Promise.all([
    getWalletSummary(memberId),
    getSocietySetting('minWalletWithdrawal'),
    findOverdueObligations(prisma, memberId, today),
    hasOpenSettlementCase(prisma, memberId),
    prisma.bankAccount.findMany({
      where: { userId: memberId, isVerified: true },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        bankName: true,
        accountNumber: true,
        accountName: true,
        isPrimary: true,
        nameCheckOverrideAt: true,
      },
    }),
    prisma.user.findUnique({ where: { id: memberId }, select: { name: true } }),
    getSocietySetting('bankNamePolicy'),
  ])
  const bankNamePolicy = normaliseBankNamePolicy(rawPolicy)
  const annotatedAccounts = accounts.map((acc) => {
    const check = member?.name
      ? evaluateBankAccountNamePolicy(member.name, acc, bankNamePolicy)
      : { compliant: true, overridden: Boolean(acc.nameCheckOverrideAt) }
    return {
      id: acc.id,
      bankName: acc.bankName,
      accountNumber: acc.accountNumber,
      accountName: acc.accountName,
      isPrimary: acc.isPrimary,
      policyCompliant: check.compliant,
      nameCheckOverridden: check.overridden,
    }
  })
  return {
    wallet,
    minimum: roundMoney(minimum),
    overdue,
    settlementOpen,
    bankNamePolicy,
    accounts: annotatedAccounts,
  }
}

export async function listWalletWithdrawals(params: {
  memberId?: string
  statuses?: WalletWithdrawalStatus[]
  page?: number
  pageSize?: number
}) {
  const pageSize = Math.min(Math.max(params.pageSize ?? 25, 1), 100)
  const page = Math.max(params.page ?? 1, 1)
  const where: Prisma.WalletWithdrawalWhereInput = {
    ...(params.memberId ? { memberId: params.memberId } : {}),
    ...(params.statuses?.length ? { status: { in: params.statuses } } : {}),
  }
  const [total, rows] = await Promise.all([
    prisma.walletWithdrawal.count({ where }),
    prisma.walletWithdrawal.findMany({
      where,
      orderBy: params.memberId ? [{ requestedAt: 'desc' }, { id: 'desc' }] : [{ requestedAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        member: { select: { id: true, name: true, username: true } },
        approvedBy: { select: { id: true, name: true } },
        paidBy: { select: { id: true, name: true } },
        rejectedBy: { select: { id: true, name: true } },
        failedBy: { select: { id: true, name: true } },
        disbursement: { select: { disbursementNumber: true } },
      },
    }),
  ])
  return { total, page, pageSize, rows }
}
