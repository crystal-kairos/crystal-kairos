'use server'

import { revalidatePath } from 'next/cache'
import { Prisma } from '@/generated/prisma/client'
import {
  AdminPermission,
  MembershipStatus,
  PasswordSetupTokenPurpose,
  UserRole,
  EAjoMemberStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AllMembersQueryParams } from '@/types/members.interface'
import { assignMembershipNumberWithRetry } from '@/lib/membership-number'
import {
  onMembershipApproved,
  onMembershipRejected,
} from '@/features/notification/triggers/member.triggers'
import { issuePasswordSetupToken } from '@/lib/authz/tokens'
import {
  assertTargetUserIsMember,
  requireAnyPermission,
  requireMemberOrStaffWithPermission,
  requirePermission,
} from '@/lib/authz/guards'
import { MembersLoansQueryParams } from '@/types/loans.interface'
import { logStaffSensitiveDataView, queryMemberAuditEvents } from '@/lib/services/audit.service'
import { normalisePage, pageMeta, pickSortDirection, pickSortField } from '@/lib/domain/pagination'
import {
  buildMembersWhere,
  MEMBER_LIST_SELECT,
  memberOrderBy,
  resolveMemberSort,
} from '@/lib/services/members-query.service'
import { ADMIN_NAV_SECTION_PERMISSIONS } from '@/lib/authz/permissions'
import { resolveMemberOverviewAccess } from '@/lib/domain/member-overview'
import { loadMemberOverview } from '@/lib/services/member-overview.service'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { getGuaranteeUsageRecordsQuery } from '@/models/recovery/query'

export const getAllMembers = async (filters: AllMembersQueryParams) => {
  try {
    await requireAnyPermission([
      AdminPermission.MEMBERS_READ,
      AdminPermission.MEMBERS_APPROVE,
      AdminPermission.MEMBERS_CREATE,
    ])

    const { status, search, createdFrom, createdTo, gender } = filters
    const { page, pageSize, skip, take } = normalisePage(filters, { defaultPageSize: 5 })
    const { sortField, sortDirection } = resolveMemberSort(
      filters.sortField,
      filters.sortDirection,
    )

    const where = buildMembersWhere({
      status,
      search,
      createdFrom,
      createdTo,
      gender,
    })

    const [members, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        select: MEMBER_LIST_SELECT,
        skip,
        take,
        orderBy: memberOrderBy(sortField, sortDirection),
      }),
      prisma.user.count({
        where,
      }),
    ])

    return {
      success: true,
      data: members,
      meta: pageMeta(total, { page, pageSize }),
    }
  } catch (error) {
    return {
      success: false,
      data: [],
      error: error as Error,
      meta: { total: 0, page: 1, pageSize: 5, totalPages: 1 },
    }
  }
}

export const getMembersCount = async () => {
  try {
    await requireAnyPermission([
      AdminPermission.MEMBERS_READ,
      AdminPermission.MEMBERS_APPROVE,
      AdminPermission.MEMBERS_CREATE,
    ])
    const membersCount = await prisma.user.count({
      where: {
        role: UserRole.USER,
      },
    })
    return { success: true, data: membersCount }
  } catch (error) {
    return { success: false, data: 0, error: error as Error }
  }
}

export const getPendingApprovalsCount = async () => {
  try {
    await requireAnyPermission([
      AdminPermission.MEMBERS_READ,
      AdminPermission.MEMBERS_APPROVE,
    ])
    const pendingApprovalsCount = await prisma.membership.count({
      where: {
        status: MembershipStatus.PENDING,
      },
    })
    return { success: true, data: pendingApprovalsCount }
  } catch (error) {
    return { success: false, data: 0, error: error as Error }
  }
}

export const getMemberById = async (memberId: string) => {
  try {
    const actor = await requireMemberOrStaffWithPermission(memberId, [
      AdminPermission.MEMBERS_READ,
      AdminPermission.MEMBERS_APPROVE,
      AdminPermission.MEMBERS_CREATE,
      AdminPermission.PROFILE_CHANGES_REVIEW,
    ])

    const member = await prisma.user.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        email: true,
        username: true,
        name: true,
        role: true,
        hasSetPassword: true,
        photoUrl: true,
        lastLoginAt: true,
        sessionVersion: true,
        createdAt: true,
        updatedAt: true,
        userInfo: true,
        membership: true,
        bankAccounts: true,
        nextOfKin: true,
      },
    })

    if (actor.id !== memberId && member) {
      if (member.bankAccounts && member.bankAccounts.length > 0) {
        await logStaffSensitiveDataView({
          staffId: actor.id,
          staffRole: actor.role,
          memberId: member.id,
          dataType: 'BANK_DETAILS',
        }).catch(() => {})
      }
      if (member.nextOfKin) {
        await logStaffSensitiveDataView({
          staffId: actor.id,
          staffRole: actor.role,
          memberId: member.id,
          dataType: 'NEXT_OF_KIN',
        }).catch(() => {})
      }
    }

    return { success: true, data: member }
  } catch (error) {
    return { success: false, data: null, error: error as Error }
  }
}

export const approveMember = async (
  userId: string,
  _adminId: string,
  userEmail?: string,
) => {
  try {
    void userEmail
    void _adminId
    const actor = await requirePermission(AdminPermission.MEMBERS_APPROVE)
    await assertTargetUserIsMember(userId)
    const actorId = actor.id
    const { membershipNumber, result: member } =
      await assignMembershipNumberWithRetry((num) =>
        prisma.membership.update({
          where: { userId },
          data: {
            status: MembershipStatus.APPROVED,
            approvedAt: new Date(),
            approvedBy: actorId,
            membershipNumber: num,
          },
        }),
      )
    try {
      revalidatePath('/admin/members')
      revalidatePath(`/admin/members/${userId}`)
    } catch (e) {
      console.warn('revalidatePath skipped:', e instanceof Error ? e.message : e)
    }

    try {
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!baseUrl) {
        return {
          success: false,
          data: null,
          error: new Error('API URL is not set'),
        }
      }
      const issued = await issuePasswordSetupToken({
        userId,
        purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
        createdById: actorId,
      })

      if (issued.rawToken) {
        await onMembershipApproved(
          userId,
          membershipNumber,
          issued.rawToken,
        )
      }
    } catch (error) {
      console.error('Membership approved notification failed:', error)
    }

    return { success: true, data: member }
  } catch (error) {
    return { success: false, data: null, error: error as Error }
  }
}

export const rejectMember = async (
  userId: string,
  _adminId: string,
  reason: string,
) => {
  try {
    void _adminId
    await requirePermission(AdminPermission.MEMBERS_APPROVE)
    await assertTargetUserIsMember(userId)
    const member = await prisma.membership.update({
      where: { userId },
      data: {
        status: MembershipStatus.REJECTED,
        rejectionReason: reason,
      },
    })
    try {
      revalidatePath('/admin/members')
      revalidatePath(`/admin/members/${userId}`)
    } catch (e) {
      console.warn('revalidatePath skipped:', e instanceof Error ? e.message : e)
    }

    try {
      await onMembershipRejected(userId, reason)
    } catch (error) {
      console.error('Membership rejected notification failed:', error)
    }
    return { success: true, data: member }
  } catch (error) {
    return { success: false, data: null, error: error as Error }
  }
}

export const getLoanRecords = async (
  userId: string,
  filters: MembersLoansQueryParams,
) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.LOANS_READ,
      AdminPermission.LOANS_REVIEW,
      AdminPermission.LOANS_DISBURSE,
      AdminPermission.MEMBERS_READ,
    ])

    const { createdFrom, createdTo, status } = filters
    const { page, pageSize, skip, take } = normalisePage(filters, { defaultPageSize: 5 })
    const activeSortField = pickSortField(filters.sortField, ['createdAt', 'approvedAmount', 'status'] as const, 'createdAt')
    const sortDirection = pickSortDirection(filters.sortDirection, 'asc')

    const startOfCreatedFrom = createdFrom
      ? new Date(new Date(createdFrom).setHours(0, 0, 0, 0))
      : undefined
    const endOfCreatedTo = createdTo
      ? new Date(new Date(createdTo).setHours(23, 59, 59, 999))
      : undefined

    const where: Prisma.LoanWhereInput = {
      ...(status && { status }),
      // Date range filter
      ...((startOfCreatedFrom || endOfCreatedTo) && {
        createdAt: {
          ...(startOfCreatedFrom && { gte: startOfCreatedFrom }),
          ...(endOfCreatedTo && { lte: endOfCreatedTo }),
        },
      }),
      userId,
    }

    const [loanRecords, total] = await prisma.$transaction([
      prisma.loan.findMany({
        where,
        skip,
        take,
        orderBy: [{ [activeSortField]: sortDirection }, { id: sortDirection }],
      }),
      prisma.loan.count({
        where,
      }),
    ])

    return {
      success: true,
      data: loanRecords,
      meta: pageMeta(total, { page, pageSize }),
    }
  } catch (error) {
    return {
      success: false,
      data: [],
      error: error as Error,
      meta: { total: 0, page: 1, pageSize: 5, totalPages: 1 },
    }
  }
}

export const getSavingsRecords = async (userId: string) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.SAVINGS_READ,
      AdminPermission.SAVINGS_MANAGE,
      AdminPermission.SAVINGS_PAYMENTS_REVIEW,
      AdminPermission.SAVINGS_PAYOUTS_MANAGE,
      AdminPermission.MEMBERS_READ,
    ])
    const savingsRecords = await prisma.savings.findMany({
      where: { userId },
    })
    return { success: true, data: savingsRecords }
  } catch (error) {
    return { success: false, data: [], error: error as Error }
  }
}

/**
 * The member's current e-ajo participations (pending, approved or active), for the dashboard card.
 * Reads `EAjoMember`/`EAjoGroup`; the legacy single-user `EAjo` model was removed in P5-04.
 */
export const getMemberEAjoParticipations = async (userId: string) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.EAJO_READ,
      AdminPermission.EAJO_MANAGE,
      AdminPermission.EAJO_PAYMENTS_REVIEW,
      AdminPermission.MEMBERS_READ,
    ])
    const rows = await prisma.eAjoMember.findMany({
      where: {
        userId,
        status: { in: [EAjoMemberStatus.PENDING, EAjoMemberStatus.APPROVED, EAjoMemberStatus.ACTIVE] },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        payoutPosition: true,
        netPayoutAmount: true,
        totalExpectedPayout: true,
        status: true,
        group: {
          select: { id: true, title: true, contributionAmount: true, frequency: true, totalSlots: true },
        },
      },
    })
    return {
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        groupId: r.group.id,
        groupTitle: r.group.title,
        contributionAmount: Number(r.group.contributionAmount),
        frequency: r.group.frequency,
        totalSlots: r.group.totalSlots,
        payoutPosition: r.payoutPosition,
        expectedPayout: Number(r.netPayoutAmount.gt(0) ? r.netPayoutAmount : r.totalExpectedPayout),
        status: r.status,
      })),
    }
  } catch (error) {
    return { success: false, data: [], error: error as Error }
  }
}

/**
 * Retrieves activity events visible to the specific member (PR P2-06).
 * Enforces member data isolation.
 */
export const getMemberAuditEventsQuery = async (
  userId: string,
  params: { page?: number; pageSize?: number } = {},
) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.MEMBERS_READ,
      AdminPermission.AUDIT_READ,
    ])

    const result = await queryMemberAuditEvents({
      memberId: userId,
      page: params.page,
      pageSize: params.pageSize,
    })

    return { success: true, data: result }
  } catch (error) {
    return { success: false, data: null, error: error as Error }
  }
}

export interface MemberRecentReceiptSummary {
  id: string
  submissionNumber: string
  claimedAmount: number
  status: string
  categoryLabel: string
  submittedAt: string
  rejectionReason: string | null
}

/**
 * Lightweight recent receipt submissions for a member's dashboard (P4-06).
 * Enforces member self-access or staff read/review permission and uses minimal selects.
 */
export const getMemberRecentSubmissions = async (userId: string, limit = 5) => {
  try {
    await requireMemberOrStaffWithPermission(userId, [
      AdminPermission.TRANSACTIONS_READ,
      AdminPermission.TRANSACTIONS_REVIEW,
      AdminPermission.MEMBERS_READ,
    ])

    const take = Math.min(Math.max(Math.floor(limit), 1), 20)
    const rows = await prisma.paymentSubmission.findMany({
      where: { memberId: userId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      take,
      select: {
        id: true,
        submissionNumber: true,
        claimedAmount: true,
        status: true,
        submittedAt: true,
        rejectionReason: true,
        targets: { select: { targetType: true }, take: 1 },
      },
    })

    const data: MemberRecentReceiptSummary[] = rows.map((row) => {
      const targetType = row.targets[0]?.targetType
      const categoryLabel =
        targetType === 'SAVINGS'
          ? 'Savings deposit'
          : targetType === 'LOAN'
            ? 'Loan repayment'
            : targetType === 'EAJO'
              ? 'E-ajo contribution'
              : targetType === 'FEE'
                ? 'Loan fee'
                : 'Wallet top-up'
      return {
        id: row.id,
        submissionNumber: row.submissionNumber,
        claimedAmount: Number(row.claimedAmount),
        status: row.status,
        categoryLabel,
        submittedAt: row.submittedAt.toISOString(),
        rejectionReason: row.rejectionReason,
      }
    })

    return { success: true as const, data }
  } catch (error) {
    return {
      success: false as const,
      data: [] as MemberRecentReceiptSummary[],
      error: error instanceof Error ? error.message : 'Failed to load recent receipts.',
    }
  }
}

/**
 * UF-10: data for the member detail mini-dashboard (admin). Staff who may open the member page
 * (`ADMIN_NAV_SECTION_PERMISSIONS.members`) get the member's identifiers plus each overview card
 * their own permissions allow (`resolveMemberOverviewAccess`); a card they may not see is not read.
 * Read-only and not audited (bank and next-of-kin views are audited by `getMemberById`).
 */
export const getMemberOverviewForStaff = async (memberId: string) => {
  try {
    const actor = await requireAnyPermission(ADMIN_NAV_SECTION_PERMISSIONS.members)
    await assertTargetUserIsMember(memberId)

    const member = await prisma.user.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        username: true,
        membership: { select: { membershipNumber: true, legacyMembershipNumber: true } },
      },
    })
    if (!member) {
      return { success: false as const, error: 'Member not found.', code: 'NOT_FOUND' }
    }

    const access = resolveMemberOverviewAccess(actor.role, actor.permissions)
    const target = {
      id: member.id,
      username: member.username,
      membershipNumber: member.membership?.membershipNumber ?? null,
    }

    const overview = await loadMemberOverview(target, access, {
      // OQ-22 usage records: reuse the existing query (it applies its own guard).
      loadUsage: async () => {
        const res = await getGuaranteeUsageRecordsQuery(memberId)
        if (!res.success) return null
        return res.data.map((r) => ({
          id: r.id,
          role: r.role,
          usedOn: r.usedOn,
          amount: Number(r.amount),
          borrowerName: r.borrowerName,
          guarantorName: r.guarantorName,
          label: r.label,
          reversed: r.reversed,
          caseHref: `/admin/recovery/${r.caseId}`,
        }))
      },
    })

    return {
      success: true as const,
      data: {
        member: {
          id: member.id,
          membershipNumber: target.membershipNumber,
          legacyMembershipNumber: member.membership?.legacyMembershipNumber ?? null,
          hasMembership: Boolean(member.membership),
        },
        access,
        overview,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMemberOverviewForStaff',
      fallbackMessage: 'Failed to load the member overview.',
      context: { memberId },
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
