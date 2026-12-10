'use server'

import { revalidatePath } from 'next/cache'
import { requireOwner, requireStaffSession } from '@/lib/authz/guards'
import { UserRole } from '@/generated/prisma/enums'
import { requireStepUp } from '@/lib/authz/step-up'
import { AppError } from '@/lib/errors/app-error'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { prisma } from '@/lib/prisma'
import {
  ACCOUNT_SECURITY_OPERATIONS,
  hasAccountSecurityAuthority,
  type AccountSecurityOperation,
} from '@/lib/domain/account-security'
import {
  getAccountSecurityStatus,
  performAccountSecurityOperation,
} from '@/lib/services/account-security.service'

/**
 * OQ-42 / F-01: security state of another user's account and what the signed-in staff member may
 * do to it. `data` is `null` when they may do nothing (the panel is then not shown).
 */
export async function getAccountSecurityStatusAction(userId: string) {
  try {
    const actor = await requireStaffSession()
    const status = await getAccountSecurityStatus(actor, userId)
    return { success: true as const, data: status }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getAccountSecurityStatusAction',
      fallbackMessage: 'Could not load the account security details.',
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

/**
 * OQ-42 / F-01: reset MFA, unlock, sign out everywhere, deactivate or reactivate another user's
 * account. Needs a written reason and a fresh step-up; the rules are re-checked on the server.
 */
export async function performAccountSecurityAction(input: {
  userId: string
  operation: AccountSecurityOperation
  reason: string
}) {
  try {
    const actor = await requireStaffSession()
    if (!ACCOUNT_SECURITY_OPERATIONS.includes(input.operation)) {
      throw new AppError('BAD_REQUEST', 'Unknown account action.')
    }
    const target = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, role: true },
    })
    if (!target) throw new AppError('NOT_FOUND', 'User not found.')

    // Refuse before asking for step-up when the actor may never do this to this kind of account.
    const authority = hasAccountSecurityAuthority(actor, target, input.operation)
    if (!authority.allowed) throw new AppError('FORBIDDEN', authority.reason)

    await requireStepUp(actor)

    const result = await performAccountSecurityOperation({
      actor,
      targetUserId: target.id,
      operation: input.operation,
      reason: input.reason,
    })

    try {
      revalidatePath(`/admin/members/${target.id}`)
      revalidatePath(`/admin/settings/staff/${target.id}`)
      revalidatePath('/admin/members')
      revalidatePath('/admin/settings')
    } catch {}

    return { success: true as const, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'performAccountSecurityAction',
      fallbackMessage: 'The account could not be changed.',
      context: { userId: input.userId, operation: input.operation },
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

/** OQ-42 / F-01: the owner's security page for one staff account. */
export async function getStaffAccountForOwnerAction(staffId: string) {
  try {
    const actor = await requireOwner()
    const staff = await prisma.user.findFirst({
      where: { id: staffId, role: { in: [UserRole.ADMIN, UserRole.OWNER] } },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
        _count: { select: { adminPermissionGrants: true } },
      },
    })
    if (!staff) throw new AppError('NOT_FOUND', 'Staff account not found.')
    const status = await getAccountSecurityStatus(actor, staff.id)
    return {
      success: true as const,
      data: {
        staff: {
          id: staff.id,
          name: staff.name,
          email: staff.email,
          role: staff.role,
          createdAt: staff.createdAt,
          permissionCount: staff._count.adminPermissionGrants,
        },
        status,
        isSelf: staff.id === actor.id,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getStaffAccountForOwnerAction',
      fallbackMessage: 'Could not load the staff account.',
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
