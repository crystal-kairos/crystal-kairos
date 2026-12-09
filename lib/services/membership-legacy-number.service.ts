import { prisma } from '@/lib/prisma'
import { UserRole } from '@/generated/prisma/enums'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers } from '@/lib/db/concurrency'
import { validateLegacyMembershipNumber } from '@/lib/domain/membership-number'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'

/**
 * UF-10: staff add, correct or remove a member's old membership number (UF-07's
 * `Membership.legacyMembershipNumber`) from the member detail page.
 *
 * - Validated with `validateLegacyMembershipNumber` (trimmed; blank = remove).
 * - Unique ignoring case (index `memberships_legacyMembershipNumber_unique`); a duplicate is a
 *   field error on `legacyMembershipNumber`.
 * - Every change is audited (`MEMBER.LEGACY_NUMBER_CHANGED`) with the old and the new value.
 *   Saving the same value again changes nothing and writes no event.
 */

export const LEGACY_NUMBER_DUPLICATE_MESSAGE = 'Another member already has this old membership number.'

export interface UpdateLegacyMembershipNumberInput {
  memberId: string
  value: string | null | undefined
  actor: { id: string; role: UserRole | string }
}

export interface UpdateLegacyMembershipNumberResult {
  changed: boolean
  previous: string | null
  current: string | null
}

function duplicateError(): AppError {
  return new AppError('CONFLICT', LEGACY_NUMBER_DUPLICATE_MESSAGE, {
    fieldErrors: { legacyMembershipNumber: [LEGACY_NUMBER_DUPLICATE_MESSAGE] },
  })
}

function isLegacyUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; meta?: unknown; message?: string } | null
  if (e?.code !== 'P2002') return false
  return /legacyMembershipNumber/i.test(`${JSON.stringify(e.meta ?? '')} ${e.message ?? ''}`)
}

export async function updateLegacyMembershipNumber(
  input: UpdateLegacyMembershipNumberInput,
): Promise<UpdateLegacyMembershipNumberResult> {
  const validation = validateLegacyMembershipNumber(input.value)
  if (!validation.valid) {
    throw new AppError('VALIDATION_ERROR', validation.error, {
      fieldErrors: { legacyMembershipNumber: [validation.error] },
    })
  }
  const next = validation.value

  try {
    return await prisma.$transaction(async (tx) => {
      await lockMembers(tx, [input.memberId])

      const membership = await tx.membership.findUnique({
        where: { userId: input.memberId },
        select: { id: true, legacyMembershipNumber: true, user: { select: { role: true } } },
      })
      if (!membership) {
        throw new AppError('NOT_FOUND', 'This member has no membership record yet.')
      }
      if (membership.user.role !== UserRole.USER) {
        throw new AppError('STAFF_CANNOT_BE_MEMBER', 'Staff accounts cannot hold a membership number.')
      }

      const previous = membership.legacyMembershipNumber ?? null
      if (previous === next) {
        return { changed: false, previous, current: next }
      }

      if (next) {
        const clash = await tx.membership.findFirst({
          where: {
            id: { not: membership.id },
            legacyMembershipNumber: { equals: next, mode: 'insensitive' },
          },
          select: { id: true },
        })
        if (clash) throw duplicateError()
      }

      await tx.membership.update({
        where: { id: membership.id },
        data: { legacyMembershipNumber: next },
      })

      await recordAuditEvent(
        {
          actorId: input.actor.id,
          actorRole: input.actor.role as UserRole,
          affectedUserId: input.memberId,
          action: AuditAction.MEMBER_LEGACY_NUMBER_CHANGED,
          entityType: 'Membership',
          entityId: membership.id,
          outcome: AuditOutcome.SUCCESS,
          beforeState: { legacyMembershipNumber: previous },
          afterState: { legacyMembershipNumber: next },
          metadata: {
            change: previous === null ? 'ADDED' : next === null ? 'REMOVED' : 'CORRECTED',
          },
        },
        tx,
      )

      return { changed: true, previous, current: next }
    })
  } catch (error) {
    // Two staff saving the same number at once: the partial unique index decides.
    if (isLegacyUniqueViolation(error)) throw duplicateError()
    throw error
  }
}
