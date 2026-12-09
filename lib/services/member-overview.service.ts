import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  DisbursementStatus,
  EAjoMemberStatus,
  GuaranteeState,
  GuaranteeType,
  LoanStatus,
  PaymentPeriodStatus,
  PaymentSubmissionStatus,
  ProfileChangeStatus,
  RecoveryCaseStatus,
  SavingsStatus,
  WalletWithdrawalStatus,
} from '@/generated/prisma/enums'
import { formatDateOnly, lagosToday } from '@/lib/domain/dates'
import { roundMoney } from '@/lib/domain/money'
import {
  earliestDueDate,
  MEMBER_OVERVIEW_LIST_LIMIT,
  memberFilteredHref,
  type MemberOverviewAccess,
  type MemberOverviewSection,
} from '@/lib/domain/member-overview'
import { getEAjoPeriodOutstanding, getLoanInstalmentOutstanding } from '@/lib/services/schedules.service'
import { getWalletSummary } from '@/lib/services/wallet.service'

/**
 * UF-10: the data behind the admin member detail mini-dashboard. Callers check who the viewer
 * is and pass the resolved `access` (see `getMemberOverviewForStaff`); a section the viewer may
 * not see is never read. Every list is short (`MEMBER_OVERVIEW_LIST_LIMIT`) and comes with a count
 * and a link to the full admin page. Read-only: nothing here writes or audits.
 */

const LIMIT = MEMBER_OVERVIEW_LIST_LIMIT
const ZERO = new Prisma.Decimal(0)
const money = (d: Prisma.Decimal | number | string) => roundMoney(d).toNumber()
const iso = (d: Date | null | undefined) => (d ? formatDateOnly(d) : null)

export interface OverviewActivityRow {
  id: string
  label: string
  reference: string
  direction: 'IN' | 'OUT' | 'RECEIPT'
  amount: number
  status: string
  occurredAt: string
}

export interface OverviewWallet {
  totalBalance: number
  availableBalance: number
  heldBalance: number
  /** null when the viewer may see balances but not money activity. */
  activity: OverviewActivityRow[] | null
}

export interface OverviewSavingsPlan {
  id: string
  title: string
  status: SavingsStatus
  balance: number
  nextDueDate: string | null
  overduePeriods: number
  maturityDate: string | null
}

export interface OverviewSavings {
  openCount: number
  closedCount: number
  totalBalance: number
  plans: OverviewSavingsPlan[]
  viewAllHref: string
}

export interface OverviewLoan {
  id: string
  status: LoanStatus
  principal: number
  outstanding: number
  overdueInstalments: number
  nextInstalment: { number: number; dueDate: string; amount: number } | null
}

export interface OverviewLoans {
  openCount: number
  totalOutstanding: number
  applicationsInProgress: number
  loans: OverviewLoan[]
  viewAllHref: string
}

export interface OverviewEAjoParticipation {
  id: string
  groupId: string
  groupTitle: string
  slot: number
  totalSlots: number
  status: EAjoMemberStatus
  payoutStatus: string | null
  netPayout: number
  payoutDueDate: string | null
  nextContributionDue: string | null
  overduePeriods: number
}

export interface OverviewEAjo {
  count: number
  participations: OverviewEAjoParticipation[]
}

export interface OverviewGuarantee {
  id: string
  type: GuaranteeType
  applicantName: string
  state: GuaranteeState
  /** What the guarantor agreed to cover (or is asked to, while pending). */
  amount: number
  /** Savings actually held for it now (0 when the borrower's own savings cover the loan). */
  reserved: number
  href: string | null
}

export interface OverviewGuaranteeUsage {
  id: string
  role: 'GUARANTOR' | 'BORROWER'
  usedOn: string
  amount: number
  borrowerName: string
  guarantorName: string
  label: string
  reversed: boolean
  caseHref: string
}

export interface OverviewGuarantees {
  count: number
  totalReserved: number
  guarantees: OverviewGuarantee[]
  /** null when the viewer may not see usage records. */
  usage: OverviewGuaranteeUsage[] | null
}

export interface OverviewOpenItems {
  receipts: { count: number; href: string } | null
  recoveryCases: { count: number; href: string; cases: Array<{ id: string; status: RecoveryCaseStatus; dueDate: string; href: string }> } | null
  withdrawals: { count: number; amount: number; href: string } | null
  profileChanges: { count: number; href: string } | null
}

export interface MemberOverviewData {
  wallet: OverviewWallet | null
  savings: OverviewSavings | null
  loans: OverviewLoans | null
  eajo: OverviewEAjo | null
  guarantees: OverviewGuarantees | null
  openItems: OverviewOpenItems | null
  /** Sections that failed to load (the card shows a short error instead of the numbers). */
  errors: Partial<Record<MemberOverviewSection, string>>
}

export interface MemberOverviewTarget {
  id: string
  username: string
  membershipNumber: string | null
}

const OPEN_SAVINGS: SavingsStatus[] = [
  SavingsStatus.PENDING,
  SavingsStatus.ACTIVE,
  SavingsStatus.MATURED,
  SavingsStatus.WITHDRAWAL_PENDING,
]
const OPEN_LOANS: LoanStatus[] = [LoanStatus.ACTIVE, LoanStatus.OVERDUE, LoanStatus.DISBURSED, LoanStatus.DEFAULTED]
const LOAN_APPLICATIONS: LoanStatus[] = [
  LoanStatus.PENDING,
  LoanStatus.APPROVED,
  LoanStatus.AWAITING_RECONSENT,
  LoanStatus.ACCEPTED,
]
const UNPAID_PERIOD: PaymentPeriodStatus[] = [
  PaymentPeriodStatus.PENDING,
  PaymentPeriodStatus.ONGOING,
  PaymentPeriodStatus.OVERDUE,
  PaymentPeriodStatus.IN_REVIEW,
]
const OPEN_EAJO: EAjoMemberStatus[] = [EAjoMemberStatus.PENDING, EAjoMemberStatus.APPROVED, EAjoMemberStatus.ACTIVE]
const LIVE_GUARANTEE: GuaranteeState[] = [
  GuaranteeState.PENDING,
  GuaranteeState.CONSENTED,
  GuaranteeState.AWAITING_RECONSENT,
]
const OPEN_RECOVERY: RecoveryCaseStatus[] = [
  RecoveryCaseStatus.ELIGIBLE,
  RecoveryCaseStatus.NOTICE_ISSUED,
  RecoveryCaseStatus.READY_FOR_EXECUTION,
  RecoveryCaseStatus.ON_HOLD,
  RecoveryCaseStatus.EXECUTED,
]

const RECEIPT_LABEL: Record<string, string> = {
  SAVINGS: 'Savings deposit receipt',
  LOAN: 'Loan repayment receipt',
  EAJO: 'E-ajo contribution receipt',
  FEE: 'Loan fee receipt',
}
const PAYMENT_LABEL: Record<string, string> = {
  RECEIPT: 'Payment',
  WALLET: 'Paid from wallet',
  RECOVERY: 'Recovery payment',
  SUSPENSE_MATCH: 'Bank deposit matched',
}
const PAYOUT_LABEL: Record<string, string> = {
  LOAN_DISBURSEMENT: 'Loan paid out',
  SAVINGS_PAYOUT: 'Savings paid out',
  EAJO_PAYOUT: 'E-ajo payout',
  WALLET_WITHDRAWAL: 'Wallet withdrawal',
  MEMBER_SETTLEMENT: 'Settlement payout',
}

async function loadWallet(memberId: string, withActivity: boolean): Promise<OverviewWallet> {
  const [summary, activity] = await Promise.all([
    getWalletSummary(memberId),
    withActivity ? loadMoneyActivity(memberId) : Promise.resolve(null),
  ])
  return {
    totalBalance: money(summary.totalBalance),
    availableBalance: money(summary.availableBalance),
    heldBalance: money(summary.heldBalance),
    activity,
  }
}

/**
 * Latest money activity, newest first: receipts the member uploaded, payments without a receipt
 * (wallet, recovery, matched deposits) and payouts — the same sources as the member dashboard
 * (`getMemberRecentSubmissions` + `getMemberRecentMoneyActivity`).
 */
async function loadMoneyActivity(memberId: string): Promise<OverviewActivityRow[]> {
  const [receipts, payments, payouts] = await Promise.all([
    prisma.paymentSubmission.findMany({
      where: { memberId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
      select: {
        id: true,
        submissionNumber: true,
        claimedAmount: true,
        status: true,
        submittedAt: true,
        targets: { select: { targetType: true }, take: 1 },
      },
    }),
    prisma.payment.findMany({
      where: { memberId, submissionId: null },
      orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
      select: { id: true, paymentNumber: true, source: true, totalConfirmedAmount: true, status: true, confirmedAt: true },
    }),
    prisma.disbursement.findMany({
      where: { recipientUserId: memberId, status: { in: [DisbursementStatus.PAID, DisbursementStatus.FAILED] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
      select: { id: true, disbursementNumber: true, purpose: true, amount: true, status: true, disbursedAt: true, createdAt: true },
    }),
  ])

  const rows: Array<OverviewActivityRow & { at: number }> = [
    ...receipts.map((r) => ({
      id: r.id,
      label: RECEIPT_LABEL[r.targets[0]?.targetType ?? ''] ?? 'Wallet top-up receipt',
      reference: r.submissionNumber,
      direction: 'RECEIPT' as const,
      amount: money(r.claimedAmount),
      status: r.status,
      occurredAt: r.submittedAt.toISOString(),
      at: r.submittedAt.getTime(),
    })),
    ...payments.map((p) => ({
      id: p.id,
      label: PAYMENT_LABEL[p.source] ?? 'Payment',
      reference: p.paymentNumber,
      direction: 'IN' as const,
      amount: money(p.totalConfirmedAmount),
      status: p.status,
      occurredAt: p.confirmedAt.toISOString(),
      at: p.confirmedAt.getTime(),
    })),
    ...payouts.map((d) => {
      const at = d.disbursedAt ?? d.createdAt
      return {
        id: d.id,
        label: PAYOUT_LABEL[d.purpose] ?? 'Payout',
        reference: d.disbursementNumber,
        direction: 'OUT' as const,
        amount: money(d.amount),
        status: d.status,
        occurredAt: at.toISOString(),
        at: at.getTime(),
      }
    }),
  ]
  return rows
    .sort((a, b) => b.at - a.at)
    .slice(0, LIMIT)
    .map((r): OverviewActivityRow => ({
      id: r.id,
      label: r.label,
      reference: r.reference,
      direction: r.direction,
      amount: r.amount,
      status: r.status,
      occurredAt: r.occurredAt,
    }))
}

async function loadSavings(member: MemberOverviewTarget, today: string): Promise<OverviewSavings> {
  const plans = await prisma.savings.findMany({
    where: { userId: member.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      currentBalance: true,
      maturityDate: true,
      product: { select: { title: true } },
    },
  })
  const open = plans.filter((p) => OPEN_SAVINGS.includes(p.status))
  const shown = open.slice(0, LIMIT)
  const periods = shown.length
    ? await prisma.savingsPeriod.findMany({
        where: { savingsId: { in: shown.map((p) => p.id) }, status: { in: UNPAID_PERIOD } },
        select: { savingsId: true, dueDate: true, amountDue: true, amountPaid: true, status: true },
      })
    : []

  return {
    openCount: open.length,
    closedCount: plans.length - open.length,
    totalBalance: money(open.reduce((s, p) => s.plus(p.currentBalance), ZERO)),
    viewAllHref: memberFilteredHref('/admin/savings', member),
    plans: shown.map((p) => {
      const own = periods.filter((x) => x.savingsId === p.id && x.amountPaid.lt(x.amountDue))
      return {
        id: p.id,
        title: p.product?.title ?? 'Savings plan',
        status: p.status,
        balance: money(p.currentBalance),
        nextDueDate: earliestDueDate(own.map((x) => formatDateOnly(x.dueDate))),
        overduePeriods: own.filter((x) => x.status === PaymentPeriodStatus.OVERDUE || formatDateOnly(x.dueDate) < today).length,
        maturityDate: iso(p.maturityDate),
      }
    }),
  }
}

async function loadLoans(member: MemberOverviewTarget, today: string): Promise<OverviewLoans> {
  const [loans, applicationsInProgress] = await Promise.all([
    prisma.loan.findMany({
      where: { userId: member.id, status: { in: OPEN_LOANS } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        status: true,
        approvedAmount: true,
        requestedAmount: true,
        instalments: {
          orderBy: { instalmentNumber: 'asc' },
          select: {
            instalmentNumber: true,
            dueDate: true,
            status: true,
            principalDue: true,
            principalPaid: true,
            interestDue: true,
            interestPaid: true,
            penaltyAssessed: true,
            penaltyPaid: true,
            penaltyWaived: true,
            principalWrittenOff: true,
            interestWrittenOff: true,
          },
        },
      },
    }),
    prisma.loan.count({ where: { userId: member.id, status: { in: LOAN_APPLICATIONS } } }),
  ])

  let totalOutstanding = ZERO
  const rows: OverviewLoan[] = loans.map((loan) => {
    let outstanding = ZERO
    let overdue = 0
    let next: OverviewLoan['nextInstalment'] = null
    for (const inst of loan.instalments) {
      // Write-off aware (P3-06B): written-off principal/interest is no longer owed.
      const owed = getLoanInstalmentOutstanding(inst).totalOutstanding
      if (owed.lte(0)) continue
      outstanding = outstanding.plus(owed)
      const due = formatDateOnly(inst.dueDate)
      if (due < today || inst.status === PaymentPeriodStatus.OVERDUE) overdue += 1
      if (!next) next = { number: inst.instalmentNumber, dueDate: due, amount: money(owed) }
    }
    totalOutstanding = totalOutstanding.plus(outstanding)
    return {
      id: loan.id,
      status: loan.status,
      principal: money(loan.approvedAmount ?? loan.requestedAmount),
      outstanding: money(outstanding),
      overdueInstalments: overdue,
      nextInstalment: next,
    }
  })

  return {
    openCount: rows.length,
    totalOutstanding: money(totalOutstanding),
    applicationsInProgress,
    loans: rows.slice(0, LIMIT),
    viewAllHref: memberFilteredHref('/admin/loans', member),
  }
}

async function loadEAjo(memberId: string, today: string): Promise<OverviewEAjo> {
  const rows = await prisma.eAjoMember.findMany({
    where: { userId: memberId, status: { in: OPEN_EAJO } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      payoutPosition: true,
      status: true,
      netPayoutAmount: true,
      totalExpectedPayout: true,
      group: { select: { id: true, title: true, totalSlots: true } },
      payout: { select: { status: true, netPayout: true, payoutDueDate: true } },
      contributionPeriods: {
        where: { status: { in: UNPAID_PERIOD } },
        select: {
          dueDate: true,
          status: true,
          contributionDue: true,
          contributionPaid: true,
          penaltyAssessed: true,
          penaltyPaid: true,
          penaltyWaived: true,
          contributionWrittenOff: true,
        },
      },
    },
  })

  return {
    count: rows.length,
    participations: rows.slice(0, LIMIT).map((r) => {
      const owed = r.contributionPeriods.filter((p) => getEAjoPeriodOutstanding(p).totalOutstanding.gt(0))
      return {
        id: r.id,
        groupId: r.group.id,
        groupTitle: r.group.title,
        slot: r.payoutPosition,
        totalSlots: r.group.totalSlots,
        status: r.status,
        payoutStatus: r.payout?.status ?? null,
        netPayout: money(r.payout?.netPayout ?? (r.netPayoutAmount.gt(0) ? r.netPayoutAmount : r.totalExpectedPayout)),
        payoutDueDate: iso(r.payout?.payoutDueDate),
        nextContributionDue: earliestDueDate(owed.map((p) => formatDateOnly(p.dueDate))),
        overduePeriods: owed.filter((p) => p.status === PaymentPeriodStatus.OVERDUE || formatDateOnly(p.dueDate) < today).length,
      }
    }),
  }
}

async function loadGuarantees(
  memberId: string,
  types: GuaranteeType[],
  usage: OverviewGuaranteeUsage[] | null,
): Promise<OverviewGuarantees> {
  const rows = types.length
    ? await prisma.guaranteeReservation.findMany({
        where: { guarantorId: memberId, state: { in: LIVE_GUARANTEE }, guaranteeType: { in: types } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          guaranteeType: true,
          state: true,
          requestedAmount: true,
          consentedAmount: true,
          reservedAmount: true,
          loanId: true,
          applicant: { select: { name: true } },
          eajoMember: { select: { groupId: true } },
        },
      })
    : []

  return {
    count: rows.length,
    // What is held now: consented guarantees hold `reservedAmount`; a pending request holds nothing yet.
    totalReserved: money(rows.reduce((s, r) => (r.state === GuaranteeState.PENDING ? s : s.plus(r.reservedAmount)), ZERO)),
    guarantees: rows.slice(0, LIMIT).map((r) => ({
      id: r.id,
      type: r.guaranteeType,
      applicantName: r.applicant.name,
      state: r.state,
      amount: money(r.consentedAmount.gt(0) ? r.consentedAmount : r.requestedAmount),
      reserved: money(r.state === GuaranteeState.PENDING ? ZERO : r.reservedAmount),
      href:
        r.guaranteeType === GuaranteeType.LOAN && r.loanId
          ? `/admin/loans/${r.loanId}`
          : r.eajoMember
            ? `/admin/eajo/${r.eajoMember.groupId}`
            : null,
    })),
    usage: usage ? usage.slice(0, LIMIT) : null,
  }
}

async function loadOpenItems(member: MemberOverviewTarget, access: MemberOverviewAccess): Promise<OverviewOpenItems> {
  const [receipts, cases, caseCount, withdrawals, profileChanges] = await Promise.all([
    access.openItems.receipts
      ? prisma.paymentSubmission.count({ where: { memberId: member.id, status: PaymentSubmissionStatus.SUBMITTED } })
      : null,
    access.openItems.recoveryCases
      ? prisma.recoveryCase.findMany({
          where: { borrowerId: member.id, status: { in: OPEN_RECOVERY } },
          orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
          take: LIMIT,
          select: { id: true, status: true, dueDate: true },
        })
      : null,
    access.openItems.recoveryCases
      ? prisma.recoveryCase.count({ where: { borrowerId: member.id, status: { in: OPEN_RECOVERY } } })
      : null,
    access.openItems.withdrawals
      ? prisma.walletWithdrawal.aggregate({
          where: {
            memberId: member.id,
            status: { in: [WalletWithdrawalStatus.REQUESTED, WalletWithdrawalStatus.APPROVED] },
          },
          _count: { _all: true },
          _sum: { amount: true },
        })
      : null,
    access.openItems.profileChanges
      ? prisma.profileChangeRequest.count({ where: { userId: member.id, status: ProfileChangeStatus.PENDING } })
      : null,
  ])

  return {
    receipts: receipts === null ? null : { count: receipts, href: memberFilteredHref('/admin/verification', member) },
    recoveryCases:
      cases === null || caseCount === null
        ? null
        : {
            count: caseCount,
            href: '/admin/recovery',
            cases: cases.map((c) => ({
              id: c.id,
              status: c.status,
              dueDate: formatDateOnly(c.dueDate),
              href: `/admin/recovery/${c.id}`,
            })),
          },
    withdrawals:
      withdrawals === null
        ? null
        : {
            count: withdrawals._count._all,
            amount: money(withdrawals._sum.amount ?? ZERO),
            href: '/admin/wallet-withdrawals?filter=open',
          },
    profileChanges: profileChanges === null ? null : { count: profileChanges, href: '/admin/profile-changes' },
  }
}

async function settle<T>(
  section: MemberOverviewSection,
  enabled: boolean,
  load: () => Promise<T>,
  errors: MemberOverviewData['errors'],
): Promise<T | null> {
  if (!enabled) return null
  try {
    return await load()
  } catch (error) {
    console.error(`[member-overview] ${section} failed`, error)
    errors[section] = 'Could not load this section. Refresh to try again.'
    return null
  }
}

/**
 * Loads every overview section the viewer may see, in parallel.
 * `loadUsage` is supplied by the caller (it reuses `getGuaranteeUsageRecordsQuery`).
 */
export async function loadMemberOverview(
  member: MemberOverviewTarget,
  access: MemberOverviewAccess,
  options: {
    loadUsage?: () => Promise<OverviewGuaranteeUsage[] | null>
    today?: string
  } = {},
): Promise<MemberOverviewData> {
  const today = options.today ?? lagosToday()
  const errors: MemberOverviewData['errors'] = {}
  const { sections } = access

  const [wallet, savings, loans, eajo, guarantees, openItems] = await Promise.all([
    settle('wallet', sections.wallet, () => loadWallet(member.id, access.activity), errors),
    settle('savings', sections.savings, () => loadSavings(member, today), errors),
    settle('loans', sections.loans, () => loadLoans(member, today), errors),
    settle('eajo', sections.eajo, () => loadEAjo(member.id, today), errors),
    settle(
      'guarantees',
      sections.guarantees,
      async () =>
        loadGuarantees(
          member.id,
          access.guaranteeTypes.map((t) => (t === 'LOAN' ? GuaranteeType.LOAN : GuaranteeType.EAJO)),
          access.usageRecords && options.loadUsage ? await options.loadUsage() : null,
        ),
      errors,
    ),
    settle('openItems', sections.openItems, () => loadOpenItems(member, access), errors),
  ])

  return { wallet, savings, loans, eajo, guarantees, openItems, errors }
}
