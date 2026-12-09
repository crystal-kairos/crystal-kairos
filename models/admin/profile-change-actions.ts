'use server'

import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import { revalidatePath } from 'next/cache'
import {
  AdminPermission,
  ProfileChangeStatus,
  ProfileChangeType,
  UserRole,
} from '@/generated/prisma/enums'
import { requireAnyPermission, type StaffActor } from '@/lib/authz/guards'
import { requireStepUp } from '@/lib/authz/step-up'
import { AppError } from '@/lib/errors/app-error'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { lockMembers, transition } from '@/lib/db/concurrency'
import { recordAuditEvent, AuditAction } from '@/lib/services/audit.service'
import { enqueueProfileChangeDecided } from '@/lib/services/profile-change-notifications'
import {
  maskAccountNumber,
  parseProposedValue,
  toRedactedProfileChange,
} from '@/lib/domain/profile-change'
import {
  evaluateBankAccountNamePolicy,
  matchesNamePolicy,
  normaliseBankNamePolicy,
  validateNameOverrideReason,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import {
  getSocietySetting,
  getSocietySettingInTx,
} from '@/lib/services/society-settings.service'

/**
 * Admin review actions for sensitive profile changes (PR P3-02B, UF-09).
 *
 * Approval and rejection run in one transaction that takes the member's advisory lock,
 * moves the request out of PENDING with a conditional update (exactly one row, else
 * STALE_STATE), applies the change and writes the audit event. A concurrent second
 * decision therefore fails cleanly instead of overwriting the first.
 */

export interface ProfileChangeFilter {
  status?: ProfileChangeStatus
  changeType?: ProfileChangeType
  page?: number
  limit?: number
}

export interface ApproveProfileChangeOptions {
  /** Required (min 10 chars) + step-up when approving a bank request that fails `bankNamePolicy`. */
  nameOverrideReason?: string
}

const rejectionReasonSchema = z
  .string()
  .trim()
  .min(3, 'A clear rejection reason (at least 3 characters) is required.')
  .max(500, 'Rejection reason must be 500 characters or fewer.')

function failure(error: unknown, actionName: string, fallbackMessage: string) {
  return toActionErrorResult(error, { actionName, fallbackMessage })
}

function revalidateReviewPaths(userId: string) {
  try {
    revalidatePath('/admin/profile-changes')
    revalidatePath(`/admin/members/${userId}`)
    revalidatePath(`/dashboard/${userId}/banks`)
    revalidatePath(`/dashboard/${userId}/profile`)
  } catch {
    // revalidatePath is unavailable outside a Next.js request (e.g. in tests)
  }
}

/** Loads the request and enforces the checks that do not need the member lock. */
async function loadReviewableRequest(requestId: string, reviewerId: string) {
  const request = await prisma.profileChangeRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      userId: true,
      changeType: true,
      status: true,
      proposedValue: true,
      user: { select: { role: true, name: true } },
    },
  })

  if (!request) {
    throw new AppError('NOT_FOUND', 'Profile change request not found.')
  }
  if (request.status !== ProfileChangeStatus.PENDING) {
    throw new AppError(
      'STALE_STATE',
      `Request has already been ${request.status.toLowerCase()}. Only PENDING requests can be reviewed.`,
    )
  }
  // Separation of duties: nobody reviews their own request.
  if (request.userId === reviewerId) {
    throw new AppError(
      'FORBIDDEN',
      'Separation of duties violation: You cannot review your own profile change request.',
    )
  }
  // D-15: staff accounts never hold member records, so a request for one is invalid.
  if (request.user.role !== UserRole.USER) {
    throw new AppError(
      'STAFF_CANNOT_BE_MEMBER',
      'Profile change requests can only be reviewed for member accounts.',
    )
  }

  return request
}

async function applyApprovedChange(
  tx: Prisma.TransactionClient,
  params: {
    requestId: string
    userId: string
    memberName: string
    actor: StaffActor
    changeType: ProfileChangeType
    proposedValue: unknown
    nameOverrideReason?: string
  },
): Promise<Record<string, unknown>> {
  const { requestId, userId, memberName, actor, changeType, proposedValue, nameOverrideReason } =
    params
  const parsed = parseProposedValue(changeType, proposedValue)

  switch (parsed.changeType) {
    case ProfileChangeType.PRIMARY_BANK: {
      const target = await tx.bankAccount.findFirst({
        where: { id: parsed.value.targetBankAccountId, userId },
      })
      if (!target) {
        throw new AppError(
          'CONFLICT',
          'The nominated bank account no longer exists or does not belong to the member.',
        )
      }
      if (!target.isVerified) {
        throw new AppError('CONFLICT', 'The nominated bank account is not verified.')
      }

      const bankNamePolicy = normaliseBankNamePolicy(
        await getSocietySettingInTx(tx, 'bankNamePolicy'),
      )
      const policyCheck = evaluateBankAccountNamePolicy(memberName, target, bankNamePolicy)
      let overrideData: {
        nameCheckOverrideAt?: Date
        nameCheckOverrideBy?: string
        nameCheckOverrideReason?: string
      } = {}

      if (!policyCheck.compliant) {
        if (!nameOverrideReason?.trim()) {
          throw new AppError(
            'BANK_NAME_POLICY_MISMATCH',
            `This account (${target.accountName}) fails the current ${bankNamePolicy.toLowerCase()} bank name policy. Provide a written override reason of at least 10 characters to approve it as primary.`,
            { statusCode: 422 },
          )
        }
        const reasonCheck = validateNameOverrideReason(nameOverrideReason)
        if (!reasonCheck.ok) {
          throw new AppError('VALIDATION_ERROR', reasonCheck.error, {
            statusCode: 422,
            fieldErrors: { nameOverrideReason: [reasonCheck.error] },
          })
        }
        await requireStepUp(actor)

        overrideData = {
          nameCheckOverrideAt: new Date(),
          nameCheckOverrideBy: actor.id,
          nameCheckOverrideReason: reasonCheck.reason,
        }

        await recordAuditEvent(
          {
            actorId: actor.id,
            actorRole: actor.role,
            affectedUserId: userId,
            action: AuditAction.BANK_NAME_POLICY_OVERRIDDEN,
            entityType: 'BankAccount',
            entityId: target.id,
            metadata: {
              context: 'APPROVE_PRIMARY_BANK_CHANGE',
              requestId,
              policy: bankNamePolicy,
              reason: reasonCheck.reason,
              bankName: target.bankName,
              accountNumberMasked: maskAccountNumber(target.accountNumber),
              resolvedAccountName: target.accountName,
            },
          },
          tx,
        )
      }

      // Invariant: exactly one primary account. Both writes run under the member lock.
      await tx.bankAccount.updateMany({
        where: { userId, isPrimary: true, id: { not: target.id } },
        data: { isPrimary: false },
      })
      await tx.bankAccount.update({
        where: { id: target.id },
        data: {
          isPrimary: true,
          ...overrideData,
        },
      })
      return {
        targetBankAccountId: target.id,
        bankNamePolicy,
        namePolicyOverridden: Boolean(overrideData.nameCheckOverrideAt),
      }
    }

    case ProfileChangeType.BANK_DETAILS: {
      const value = parsed.value
      const account = await tx.bankAccount.findFirst({
        where: { id: value.bankAccountId, userId },
      })
      if (!account) {
        throw new AppError(
          'CONFLICT',
          'The bank account to update no longer exists or does not belong to the member.',
        )
      }

      // Re-check A-22 at approval: another member may have registered the account since submission.
      const conflict = await tx.bankAccount.findFirst({
        where: {
          bankCode: value.bankCode,
          accountNumber: value.accountNumber,
          userId: { not: userId },
          user: { isActive: true },
        },
        select: { id: true },
      })
      if (conflict) {
        throw new AppError(
          'CONFLICT',
          'This bank account is now registered by another member. Reject this request or resolve the conflict first.',
        )
      }

      const ownDuplicate = await tx.bankAccount.findFirst({
        where: {
          userId,
          bankCode: value.bankCode,
          accountNumber: value.accountNumber,
          id: { not: account.id },
        },
        select: { id: true },
      })
      if (ownDuplicate) {
        throw new AppError('CONFLICT', 'The member has already registered this bank account.')
      }

      // UF-09: re-evaluate the proposed account name against the live bankNamePolicy at approval time.
      const bankNamePolicy = normaliseBankNamePolicy(
        await getSocietySettingInTx(tx, 'bankNamePolicy'),
      )
      const nameMatch = matchesNamePolicy(memberName, value.accountName, bankNamePolicy)

      let overrideColumns: {
        nameCheckOverrideAt: Date | null
        nameCheckOverrideBy: string | null
        nameCheckOverrideReason: string | null
      } = {
        nameCheckOverrideAt: null,
        nameCheckOverrideBy: null,
        nameCheckOverrideReason: null,
      }

      if (!nameMatch.isMatch) {
        if (!nameOverrideReason?.trim()) {
          throw new AppError(
            'BANK_NAME_POLICY_MISMATCH',
            `The proposed account name (${value.accountName}) fails the current ${bankNamePolicy.toLowerCase()} bank name policy. Provide a written override reason of at least 10 characters to approve this change.`,
            { statusCode: 422 },
          )
        }
        const reasonCheck = validateNameOverrideReason(nameOverrideReason)
        if (!reasonCheck.ok) {
          throw new AppError('VALIDATION_ERROR', reasonCheck.error, {
            statusCode: 422,
            fieldErrors: { nameOverrideReason: [reasonCheck.error] },
          })
        }
        await requireStepUp(actor)

        overrideColumns = {
          nameCheckOverrideAt: new Date(),
          nameCheckOverrideBy: actor.id,
          nameCheckOverrideReason: reasonCheck.reason,
        }

        await recordAuditEvent(
          {
            actorId: actor.id,
            actorRole: actor.role,
            affectedUserId: userId,
            action: AuditAction.BANK_NAME_POLICY_OVERRIDDEN,
            entityType: 'BankAccount',
            entityId: account.id,
            metadata: {
              context: 'APPROVE_BANK_DETAILS_CHANGE',
              requestId,
              policy: bankNamePolicy,
              reason: reasonCheck.reason,
              bankName: value.bankName,
              accountNumberMasked: maskAccountNumber(value.accountNumber),
              resolvedAccountName: value.accountName,
            },
          },
          tx,
        )
      }

      await tx.bankAccount.update({
        where: { id: account.id },
        data: {
          bankCode: value.bankCode,
          bankName: value.bankName,
          accountNumber: value.accountNumber,
          accountName: value.accountName,
          isVerified: true,
          verifiedAt: new Date(),
          ...overrideColumns,
        },
      })
      return {
        bankAccountId: account.id,
        bankNamePolicy,
        namePolicyOverridden: Boolean(overrideColumns.nameCheckOverrideAt),
      }
    }

    case ProfileChangeType.NEXT_OF_KIN: {
      const value = parsed.value
      // UF-13: requests made before account resolution carry an account name the member typed.
      // Never store it: the reviewer rejects and the member submits again with a bank lookup.
      if (!value.bankCode) {
        throw new AppError(
          'NEXT_OF_KIN_UNVERIFIED_REQUEST',
          'This request was made before next-of-kin accounts were checked with the bank. Reject it and ask the member to submit the change again.',
        )
      }
      const data = {
        name: value.name,
        phoneNumber: value.phoneNumber,
        relationship: value.relationship,
        occupation: value.occupation,
        address: value.address,
        bankName: value.bankName,
        accountNumber: value.accountNumber,
        accountName: value.accountName,
      }
      await tx.nextOfKin.upsert({
        where: { userId },
        update: data,
        create: { userId, ...data },
      })
      return {}
    }
  }
}

/**
 * Review queue listing for staff with PROFILE_CHANGES_REVIEW (or OWNER).
 * Full account numbers are removed from the returned snapshots.
 */
export const getProfileChangeRequestsAction = async (
  filters: ProfileChangeFilter = {},
) => {
  try {
    await requireAnyPermission([AdminPermission.PROFILE_CHANGES_REVIEW])

    const page = Math.max(1, filters.page || 1)
    const limit = Math.max(1, Math.min(100, filters.limit || 20))
    const skip = (page - 1) * limit

    const where: Prisma.ProfileChangeRequestWhereInput = {}
    if (filters.status) where.status = filters.status
    if (filters.changeType) where.changeType = filters.changeType

    const [total, requests, countsByStatus, rawPolicy] = await Promise.all([
      prisma.profileChangeRequest.count({ where }),
      prisma.profileChangeRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { submittedAt: 'desc' },
        include: {
          user: { select: { id: true, name: true, email: true } },
          reviewedBy: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.profileChangeRequest.groupBy({
        by: ['status'],
        _count: { id: true },
      }),
      getSocietySetting('bankNamePolicy'),
    ])
    const bankNamePolicy: BankNamePolicy = normaliseBankNamePolicy(rawPolicy)

    // Pre-fetch target bank accounts for pending PRIMARY_BANK requests so we can check
    // live policy compliance and whether an existing override already applies (UF-09).
    const pendingPrimaryAccountIds = requests
      .filter(
        (r) =>
          r.status === ProfileChangeStatus.PENDING &&
          r.changeType === ProfileChangeType.PRIMARY_BANK,
      )
      .map((r) => (r.proposedValue as { targetBankAccountId?: string } | null)?.targetBankAccountId)
      .filter((id): id is string => Boolean(id))

    const targetBankAccounts =
      pendingPrimaryAccountIds.length > 0
        ? await prisma.bankAccount.findMany({
            where: { id: { in: pendingPrimaryAccountIds } },
            select: { id: true, accountName: true, nameCheckOverrideAt: true },
          })
        : []
    const bankById = new Map(targetBankAccounts.map((b) => [b.id, b]))

    const enrichedRequests = requests.map((r) => {
      const redacted = toRedactedProfileChange(r)
      let requiresNamePolicyOverride = false
      let namePolicyReason: string | undefined

      if (r.status === ProfileChangeStatus.PENDING) {
        if (r.changeType === ProfileChangeType.BANK_DETAILS) {
          const proposed = r.proposedValue as { accountName?: string } | null
          if (proposed?.accountName) {
            const match = matchesNamePolicy(r.user.name, proposed.accountName, bankNamePolicy)
            if (!match.isMatch) {
              requiresNamePolicyOverride = true
              namePolicyReason = match.reason
            }
          }
        } else if (r.changeType === ProfileChangeType.PRIMARY_BANK) {
          const proposed = r.proposedValue as {
            targetBankAccountId?: string
            accountName?: string
          } | null
          const target = proposed?.targetBankAccountId
            ? bankById.get(proposed.targetBankAccountId)
            : null
          const accountName = target?.accountName ?? proposed?.accountName
          if (accountName) {
            const check = evaluateBankAccountNamePolicy(
              r.user.name,
              { accountName, nameCheckOverrideAt: target?.nameCheckOverrideAt ?? null },
              bankNamePolicy,
            )
            if (!check.compliant) {
              requiresNamePolicyOverride = true
              namePolicyReason = check.reason
            }
          }
        }
      }

      return {
        ...redacted,
        bankNamePolicy,
        requiresNamePolicyOverride,
        namePolicyReason,
      }
    })

    const countFor = (status: ProfileChangeStatus) =>
      countsByStatus.find((c) => c.status === status)?._count.id || 0

    return {
      success: true,
      data: {
        requests: enrichedRequests,
        bankNamePolicy,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        },
        stats: {
          pending: countFor(ProfileChangeStatus.PENDING),
          approved: countFor(ProfileChangeStatus.APPROVED),
          rejected: countFor(ProfileChangeStatus.REJECTED),
          cancelled: countFor(ProfileChangeStatus.CANCELLED),
          total: countsByStatus.reduce((acc, curr) => acc + curr._count.id, 0),
        },
      },
    }
  } catch (error) {
    const err = failure(
      error,
      'getProfileChangeRequestsAction',
      'Failed to retrieve profile change requests.',
    )
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Approves a PENDING request and applies the change atomically.
 * UF-09: approving a BANK_DETAILS or PRIMARY_BANK request that fails the live
 * `bankNamePolicy` requires a written `nameOverrideReason` (>= 10 chars) and step-up.
 */
export const approveProfileChangeRequestAction = async (
  requestId: string,
  options?: ApproveProfileChangeOptions,
) => {
  try {
    const actor = await requireAnyPermission([AdminPermission.PROFILE_CHANGES_REVIEW])
    const request = await loadReviewableRequest(requestId, actor.id)

    await prisma.$transaction(async (tx) => {
      await lockMembers(tx, [request.userId])

      // Claim the request first; a concurrent approve/reject/cancel makes this fail.
      await transition(
        tx.profileChangeRequest,
        request.id,
        ProfileChangeStatus.PENDING,
        {
          status: ProfileChangeStatus.APPROVED,
          reviewedAt: new Date(),
          reviewedById: actor.id,
        },
        'This request was already reviewed or cancelled. Refresh and try again.',
      )

      const applied = await applyApprovedChange(tx, {
        requestId: request.id,
        userId: request.userId,
        memberName: request.user.name,
        actor,
        changeType: request.changeType,
        proposedValue: request.proposedValue,
        nameOverrideReason: options?.nameOverrideReason,
      })

      await recordAuditEvent(
        {
          actorId: actor.id,
          actorRole: actor.role,
          affectedUserId: request.userId,
          action: AuditAction.PROFILE_CHANGE_APPROVED,
          entityType: 'ProfileChangeRequest',
          entityId: request.id,
          metadata: { changeType: request.changeType, ...applied },
        },
        tx,
      )
      await enqueueProfileChangeDecided(tx, {
        requestId: request.id,
        memberId: request.userId,
        changeType: request.changeType,
        approved: true,
        actorId: actor.id,
      })
    })

    revalidateReviewPaths(request.userId)
    return { success: true }
  } catch (error) {
    const err = failure(
      error,
      'approveProfileChangeRequestAction',
      'Failed to approve profile change request.',
    )
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Rejects a PENDING request. Active member records stay unchanged; the reason is kept.
 */
export const rejectProfileChangeRequestAction = async (
  requestId: string,
  reason: string,
) => {
  try {
    const actor = await requireAnyPermission([AdminPermission.PROFILE_CHANGES_REVIEW])
    const trimmedReason = rejectionReasonSchema.parse(reason ?? '')
    const request = await loadReviewableRequest(requestId, actor.id)

    await prisma.$transaction(async (tx) => {
      await lockMembers(tx, [request.userId])

      await transition(
        tx.profileChangeRequest,
        request.id,
        ProfileChangeStatus.PENDING,
        {
          status: ProfileChangeStatus.REJECTED,
          reviewedAt: new Date(),
          reviewedById: actor.id,
          rejectionReason: trimmedReason,
        },
        'This request was already reviewed or cancelled. Refresh and try again.',
      )

      await recordAuditEvent(
        {
          actorId: actor.id,
          actorRole: actor.role,
          affectedUserId: request.userId,
          action: AuditAction.PROFILE_CHANGE_REJECTED,
          entityType: 'ProfileChangeRequest',
          entityId: request.id,
          metadata: { changeType: request.changeType, rejectionReason: trimmedReason },
        },
        tx,
      )
      await enqueueProfileChangeDecided(tx, {
        requestId: request.id,
        memberId: request.userId,
        changeType: request.changeType,
        approved: false,
        rejectionReason: trimmedReason,
        actorId: actor.id,
      })
    })

    revalidateReviewPaths(request.userId)
    return { success: true }
  } catch (error) {
    const err = failure(
      error,
      'rejectProfileChangeRequestAction',
      'Failed to reject profile change request.',
    )
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
