'use server'

import { hasPermissionInSet } from '@/lib/authz/permissions'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  MembershipStatus,
  LoanStatus,
  DisbursementStatus,
  DisbursementPurpose,
  PaymentSubmissionStatus,
  ProfileChangeStatus,
  EAjoStatus,
  SavingsStatus,
  SavingsType,
} from '@/generated/prisma/enums'
import {
  AuthzError,
  requireAnyPermission,
  requirePermission,
  requireStaffSession,
} from '@/lib/authz/guards'
import { queryAuditEvents, AuditQueryParams } from '@/lib/services/audit.service'
import { getLoanPlanById } from '@/models/loans/query'
import { getLoanReviewContext } from '@/lib/services/loans.service'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import { normalisePage, pageMeta } from '@/lib/domain/pagination'

/**
 * Fetches aggregate statistics and recent activity for the Admin Dashboard.
 * All queries run concurrently with explicit selects so near-live polling stays lightweight.
 */
const PAYOUT_PURPOSE_LABEL: Record<DisbursementPurpose, string> = {
  LOAN_DISBURSEMENT: 'Loan',
  SAVINGS_PAYOUT: 'Savings',
  EAJO_PAYOUT: 'Ajo',
  WALLET_WITHDRAWAL: 'Wallet',
  MEMBER_SETTLEMENT: 'Settlement',
}

export const getAdminDashboardStats = async () => {
  try {
    await requireStaffSession()

    const [
      pendingReceiptsCount,
      acceptedLoans,
      openDisbursements,
      activeMembersCount,
      activeGroupsCount,
      pendingKycCount,
      pendingProfileChangesCount,
      recentSubmissions,
      recentPayouts,
    ] = await Promise.all([
      // 1. Receipts waiting for review (P3-07: member PaymentSubmissions, not legacy transactions)
      prisma.paymentSubmission.count({
        where: { status: PaymentSubmissionStatus.SUBMITTED },
      }),
      // 2. Money waiting to go out: loans accepted but unpaid + disbursements requested/approved
      prisma.loan.count({ where: { status: LoanStatus.ACCEPTED } }),
      prisma.disbursement.count({
        where: { status: { in: [DisbursementStatus.REQUESTED, DisbursementStatus.APPROVED] } },
      }),
      // 3. Active Members (approved KYC users)
      prisma.user.count({
        where: {
          role: 'USER',
          membership: { status: MembershipStatus.APPROVED },
        },
      }),
      // 4. Active e-ajo groups
      prisma.eAjoGroup.count({
        where: { status: EAjoStatus.ACTIVE },
      }),
      // 5. Pending KYC Documents (Memberships awaiting approval)
      prisma.membership.count({
        where: { status: MembershipStatus.PENDING },
      }),
      // 6. Pending profile-change requests
      prisma.profileChangeRequest.count({
        where: { status: ProfileChangeStatus.PENDING },
      }),
      // 7. Recent reviewed payment submissions (modern P2-07/P3-07 receipt decisions)
      prisma.paymentSubmission.findMany({
        // Decisions always set confirmedAt (also on rejection); filtering out NULL lets the
        // confirmedAt index return the newest first without sorting the table (P5-03).
        where: {
          status: { in: [PaymentSubmissionStatus.CONFIRMED, PaymentSubmissionStatus.REJECTED] },
          confirmedAt: { not: null },
        },
        orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: {
          id: true,
          submissionNumber: true,
          status: true,
          confirmedAt: true,
          submittedAt: true,
          confirmedBy: { select: { name: true } },
          targets: { select: { targetType: true }, take: 1 },
        },
      }),
      // 8. Recent paid payouts (money out)
      prisma.disbursement.findMany({
        where: { status: DisbursementStatus.PAID },
        orderBy: [{ disbursedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        take: 5,
        select: {
          id: true,
          disbursementNumber: true,
          purpose: true,
          status: true,
          disbursedAt: true,
          createdAt: true,
          disbursedBy: { select: { name: true } },
        },
      }),
    ])

    const disbursementsDueCount = acceptedLoans + openDisbursements

    const submissionActions = recentSubmissions.map((sub) => {
      const targetType = sub.targets[0]?.targetType
      const targetPrefix =
        targetType === 'SAVINGS'
          ? 'Savings'
          : targetType === 'LOAN'
            ? 'Loan'
            : targetType === 'EAJO'
              ? 'Ajo'
              : targetType === 'FEE'
                ? 'Fee'
                : 'Wallet'
      return {
        id: sub.id,
        timestamp: sub.confirmedAt || sub.submittedAt,
        adminName: sub.confirmedBy?.name || 'Admin',
        action: sub.status === PaymentSubmissionStatus.CONFIRMED ? 'Confirmed Receipt' : 'Rejected Receipt',
        target: `${targetPrefix}: ${sub.submissionNumber}`,
        status: sub.status,
      }
    })

    const payoutActions = recentPayouts.map((d) => ({
      id: d.id,
      timestamp: d.disbursedAt || d.createdAt,
      adminName: d.disbursedBy?.name || 'Admin',
      action: 'Processed Payout',
      target: `${PAYOUT_PURPOSE_LABEL[d.purpose]}: ${d.disbursementNumber}`,
      status: d.status,
    }))

    const recentActions = [...submissionActions, ...payoutActions]
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, 5)

    return {
      success: true,
      data: {
        pendingReceiptsCount,
        disbursementsDueCount,
        activeMembersCount,
        activeGroupsCount,
        pendingKycCount,
        pendingProfileChangesCount,
        recentActions,
      },
    }
  } catch (error) {
    if (error instanceof AuthzError) {
      return { success: false, error: error.message }
    }
    console.error('Error fetching admin dashboard stats:', error)
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to fetch admin stats.',
    }
  }
}

/**
 * Fetches all administrators and owners for the staff directory list
 */
export const getAdminStaffMembers = async () => {
  try {
    const actor = await requirePermission(AdminPermission.STAFF_MANAGE)

    const staff = await prisma.user.findMany({
      where: {
        role: {
          in: ['ADMIN', 'OWNER'],
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        lastLoginAt: true,
        createdAt: true,
        adminPermissionGrants: {
          select: {
            permission: true,
          },
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    })

    const formatted = staff.map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      role: s.role,
      lastLoginAt: s.lastLoginAt,
      createdAt: s.createdAt,
      permissions: s.adminPermissionGrants.map((g) => g.permission),
    }))

    return {
      success: true,
      data: formatted,
      actorRole: actor.role,
    }
  } catch (error) {
    if (error instanceof AuthzError) {
      return { success: false, error: error.message }
    }
    console.error('Error fetching admin staff:', error)
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to fetch admin staff.',
    }
  }
}

// ============================================
// E-AJO GROUP ADMIN QUERIES
// ============================================

/**
 * Fetches all eAjo groups with member counts and slot fill status
 */
export const getAllEAjoGroups = async () => {
  try {
    await requireAnyPermission([
      AdminPermission.EAJO_READ,
      AdminPermission.EAJO_MANAGE,
      AdminPermission.EAJO_PAYMENTS_REVIEW,
      AdminPermission.EAJO_PAYOUTS_MANAGE,
    ])

    const groups = await prisma.eAjoGroup.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { members: true } },
        createdByUser: { select: { name: true } },
      },
    })

    const serialized = groups.map((g) => ({
      ...g,
      contributionAmount: Number(g.contributionAmount),
    }))

    return { success: true, data: serialized }
  } catch (error) {
    console.error('Error fetching eAjo groups:', error)
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to fetch eAjo groups.',
    }
  }
}


// ============================================
// ADMIN LOANS QUERIES
// ============================================

export interface AdminLoansPageParams {
  status?: string | null
  search?: string | null
  page?: number | string | null
  pageSize?: number | string | null
}

/**
 * One page of loans for the admin Loans page (P5-03): status and member search are applied in the
 * database, newest first with the id as tie-breaker, plus per-status counts for the summary cards.
 */
export const getAllLoansQuery = async (params: AdminLoansPageParams = {}) => {
  try {
    await requireAnyPermission([
      AdminPermission.LOANS_READ,
      AdminPermission.LOANS_REVIEW,
      AdminPermission.LOANS_DISBURSE,
      AdminPermission.LOAN_SETTINGS_MANAGE,
    ])

    const status = Object.values(LoanStatus).includes(params.status as LoanStatus)
      ? (params.status as LoanStatus)
      : undefined
    const q = typeof params.search === 'string' ? params.search.trim().slice(0, 100) : ''
    const window = normalisePage(params, { defaultPageSize: 20, maxPageSize: 50 })
    const where: Prisma.LoanWhereInput = {
      ...(status ? { status } : {}),
      ...(q
        ? {
            user: {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
                { membership: { membershipNumber: { contains: q, mode: 'insensitive' } } },
              ],
            },
          }
        : {}),
    }

    const [loans, total, byStatus] = await Promise.all([
      prisma.loan.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: window.skip,
        take: window.take,
        select: {
          id: true,
          requestedAmount: true,
          approvedAmount: true,
          interestRate: true,
          duration: true,
          status: true,
          requestedAt: true,
          user: { select: { id: true, name: true, email: true, photoUrl: true } },
        },
      }),
      prisma.loan.count({ where }),
      prisma.loan.groupBy({ by: ['status'], _count: { _all: true } }),
    ])

    const counts: Partial<Record<LoanStatus, number>> = {}
    for (const row of byStatus) counts[row.status] = row._count._all

    return {
      success: true,
      data: {
        items: loans.map((loan) => ({
          ...loan,
          requestedAmount: Number(loan.requestedAmount),
          approvedAmount: loan.approvedAmount ? Number(loan.approvedAmount) : null,
          interestRate: Number(loan.interestRate),
        })),
        meta: pageMeta(total, window),
        status: status ?? null,
        search: q,
        counts: {
          all: byStatus.reduce((sum, r) => sum + r._count._all, 0),
          active: counts.ACTIVE ?? 0,
          pending: counts.PENDING ?? 0,
        },
      },
    }
  } catch (error) {
    console.error('Error fetching admin loans:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch loans.',
    }
  }
}

export const getLoanByIdQuery = async (loanId: string) => {
  try {
    const actor = await requireAnyPermission([
      AdminPermission.LOANS_READ,
      AdminPermission.LOANS_REVIEW,
      AdminPermission.LOANS_DISBURSE,
      AdminPermission.LOAN_SETTINGS_MANAGE,
    ])

    // P3-04: one review screen — consent states, capacity, lock, history, fee, receipts
    const plan = await getLoanPlanById(loanId)
    if (!plan.success || !plan.data) {
      return { success: false, error: plan.error ?? 'Loan not found.', data: null }
    }
    const loan = plan.data
    const [review, member, submissions] = await Promise.all([
      getLoanReviewContext(loanId),
      prisma.user.findUnique({
        where: { id: loan.userId },
        select: {
          id: true,
          name: true,
          email: true,
          photoUrl: true,
          createdAt: true,
          bankAccounts: {
            select: { id: true, bankName: true, accountName: true, accountNumber: true, isPrimary: true, isVerified: true },
            // Same order as disburseLoan's default destination: primary first, then the oldest.
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          },
        },
      }),
      prisma.paymentSubmission.findMany({
        where: {
          status: 'SUBMITTED',
          targets: {
            some: {
              OR: [
                { targetType: 'LOAN', targetId: loanId },
                ...(loan.fee ? [{ targetType: 'FEE' as const, targetId: loan.fee.id }] : []),
              ],
            },
          },
        },
        select: {
          id: true,
          submissionNumber: true,
          claimedAmount: true,
          paidOn: true,
          bankReference: true,
          purpose: true,
          submittedAt: true,
          receiptFileId: true,
        },
        orderBy: { submittedAt: 'asc' },
      }),
    ])

    const toNum = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : null)
    // Where the loan is paid (the member's primary account). Staff who record disbursements need
    // the full number to make the transfer; everyone else sees it masked.
    const payTo = member?.bankAccounts[0] ?? null
    const canSeeFullAccount = hasPermissionInSet(actor.role, actor.permissions, AdminPermission.LOANS_DISBURSE)
    return {
      success: true,
      data: {
        ...loan,
        disbursementAccount: payTo
          ? {
              bankName: payTo.bankName,
              accountName: payTo.accountName,
              accountNumber: canSeeFullAccount ? payTo.accountNumber : maskAccountNumber(payTo.accountNumber),
              isPrimary: payTo.isPrimary,
              isVerified: payTo.isVerified,
            }
          : null,
        member: member
          ? {
              ...member,
              bankAccounts: member.bankAccounts.map((b) => ({
                id: b.id,
                bankName: b.bankName,
                accountName: b.accountName,
                accountNumberMasked: maskAccountNumber(b.accountNumber),
                isPrimary: b.isPrimary,
                isVerified: b.isVerified,
              })),
            }
          : null,
        receiptsToReview: submissions.map((s) => ({
          ...s,
          claimedAmount: Number(s.claimedAmount),
          receiptUrl: s.receiptFileId ? `/api/files/${s.receiptFileId}` : null,
        })),
        review: review
          ? {
              eligibleSavings: review.eligibility.eligibleSavings.toNumber(),
              standaloneLimit: review.eligibility.standaloneLimit.toNumber(),
              existingExposure: review.eligibility.existingExposure.toNumber(),
              guarantorFreeCapacity: toNum(review.eligibility.guarantorFreeCapacity),
              supportNeeded: toNum(review.support?.needed),
              guaranteeReserved: toNum(review.guarantee?.reservedAmount),
              guaranteeConsentedAmount: toNum(review.guarantee?.consentedAmount),
              guarantorName: review.guarantee?.guarantor.name ?? null,
              savingsLocked: review.lien.isLocked,
              overdueInstalments: review.overdueInstalments,
              otherLoans: review.otherLoans.map((l) => ({
                id: l.id,
                status: l.status as string,
                requestedAmount: l.requestedAmount.toNumber(),
                approvedAmount: toNum(l.approvedAmount),
                duration: l.duration,
                outstandingBalance: l.outstandingBalance.toNumber(),
                createdAt: l.createdAt,
              })),
            }
          : null,
      },
    }
  } catch (error) {
    console.error('Error fetching admin loan details:', error)
    return {
      success: false,
      error: 'Failed to fetch loan details',
      data: null,
    }
  }
}

/**
 * Fetches all savings products for admin management
 */
export const getAllSavingsProducts = async () => {
  try {
    await requireAnyPermission([
      AdminPermission.SAVINGS_READ,
      AdminPermission.SAVINGS_MANAGE,
      AdminPermission.SAVINGS_PAYMENTS_REVIEW,
    ])
    const products = await prisma.savingsProduct.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        createdByUser: {
          select: { name: true, email: true },
        },
        termRates: {
          where: { isActive: true },
          orderBy: { durationMonths: 'asc' },
          select: { durationMonths: true, ratePercent: true, version: true },
        },
      },
    })
    return { success: true, data: products }
  } catch (error) {
    console.error('Error fetching admin savings products:', error)
    return {
      success: false,
      error: 'Failed to fetch savings products',
      data: [],
    }
  }
}

export interface AdminSavingsPageParams {
  status?: string | null
  search?: string | null
  page?: number | string | null
  pageSize?: number | string | null
}

/**
 * One page of members' savings plans for the admin Savings page (P5-03): status and search (member
 * name/email/username, plan type) run in the database, newest first with the id as tie-breaker.
 */
export const getAllUserSavings = async (params: AdminSavingsPageParams = {}) => {
  try {
    await requireAnyPermission([
      AdminPermission.SAVINGS_READ,
      AdminPermission.SAVINGS_MANAGE,
      AdminPermission.SAVINGS_PAYMENTS_REVIEW,
      AdminPermission.SAVINGS_PAYOUTS_MANAGE,
    ])
    const status = Object.values(SavingsStatus).includes(params.status as SavingsStatus)
      ? (params.status as SavingsStatus)
      : undefined
    const q = typeof params.search === 'string' ? params.search.trim().slice(0, 100) : ''
    const window = normalisePage(params, { defaultPageSize: 20, maxPageSize: 50 })
    const savingsTypes = Object.values(SavingsType).filter((t) => t.toLowerCase().includes(q.toLowerCase()))
    const where: Prisma.SavingsWhereInput = {
      ...(status ? { status } : {}),
      ...(q
        ? {
            OR: [
              { user: { name: { contains: q, mode: 'insensitive' } } },
              { user: { email: { contains: q, mode: 'insensitive' } } },
              { user: { username: { contains: q, mode: 'insensitive' } } },
              ...(savingsTypes.length ? [{ savingsType: { in: savingsTypes } }] : []),
            ],
          }
        : {}),
    }

    const [savings, total] = await Promise.all([
      prisma.savings.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: window.skip,
        take: window.take,
        select: {
          id: true,
          savingsType: true,
          status: true,
          targetAmount: true,
          currentBalance: true,
          totalDeposited: true,
          ratePercentSnapshot: true,
          durationMonths: true,
          createdAt: true,
          user: { select: { name: true, email: true, username: true } },
        },
      }),
      prisma.savings.count({ where }),
    ])

    return {
      success: true,
      data: {
        items: savings.map((s) => ({
          ...s,
          targetAmount: s.targetAmount ? Number(s.targetAmount) : null,
          ratePercentSnapshot: Number(s.ratePercentSnapshot),
          currentBalance: Number(s.currentBalance),
          totalDeposited: Number(s.totalDeposited),
        })),
        meta: pageMeta(total, window),
        status: status ?? null,
        search: q,
      },
    }
  } catch (error) {
    console.error('Error fetching admin user savings:', error)
    return { success: false, error: 'Failed to fetch user savings', data: null }
  }
}

/**
 * Fetches general operational ledger balances across all 22 accounts (§2.12).
 * Verifies general ledger equality: Total Debits == Total Credits.
 */
export const getOperationalLedgerBalances = async () => {
  try {
    await requireStaffSession()

    const lines = await prisma.journalLine.groupBy({
      by: ['accountType'],
      _sum: {
        debit: true,
        credit: true,
      },
    })

    const accounts = lines.map((l) => {
      const debit = l._sum.debit || new Prisma.Decimal(0)
      const credit = l._sum.credit || new Prisma.Decimal(0)
      return {
        accountType: l.accountType,
        debit,
        credit,
        netBalance: credit.minus(debit),
      }
    })

    const totalDebits = accounts.reduce((acc, a) => acc.plus(a.debit), new Prisma.Decimal(0))
    const totalCredits = accounts.reduce((acc, a) => acc.plus(a.credit), new Prisma.Decimal(0))

    return {
      success: true,
      data: {
        accounts,
        totalDebits,
        totalCredits,
        isBalanced: totalDebits.equals(totalCredits),
      },
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch ledger balances',
    }
  }
}

/**
 * Retrieves paginated audit events with rich filtering for admins/owners (PR P2-06).
 */
export const getAdminAuditEventsQuery = async (params: AuditQueryParams = {}) => {
  try {
    await requireAnyPermission([AdminPermission.AUDIT_READ])

    const result = await queryAuditEvents(params)
    return {
      success: true,
      data: result,
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch audit events',
    }
  }
}
