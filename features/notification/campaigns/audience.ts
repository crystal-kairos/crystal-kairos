/**
 * Controlled server-side audience expansion for P4-05 custom and bulk notifications.
 *
 * Non-negotiable invariants:
 * - Only defined `NotificationAudienceType` filters are supported (never arbitrary SQL/JSON from a client).
 * - Staff accounts (`OWNER`, `ADMIN`) are NEVER included (D-15).
 * - Inactive / deactivated / settlement-frozen accounts (`isActive = false`) are NEVER included.
 * - Results are deduplicated and ordered deterministically by `user.id` ascending so preview counts
 *   and actual recipient rows always match for the same database state.
 */
import {
  EAjoMemberStatus,
  EAjoStatus,
  LoanStatus,
  MembershipStatus,
  NotificationAudienceType,
  PaymentPeriodStatus,
  PaymentSubmissionStatus,
  SavingsStatus,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'
import { AppError } from '@/lib/errors/app-error'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { toDecimal } from '@/lib/domain/money'
import { instalmentOutstanding } from '@/lib/domain/loan-workflow'
import { getEAjoPeriodOutstanding } from '@/lib/services/schedules.service'
import type { NotificationDb } from '../types'
import type { AudienceSpec } from './rules'

export interface AudienceRecipient {
  id: string
  name: string
  memberNumber: string | null
}

export interface AudienceExpansionResult {
  recipients: AudienceRecipient[]
  /** Number of explicitly requested IDs skipped (staff, inactive, or unknown) for SPECIFIC_MEMBERS. */
  excludedCount: number
}

const ACTIVE_LOAN_STATUSES: LoanStatus[] = [
  LoanStatus.DISBURSED,
  LoanStatus.ACTIVE,
  LoanStatus.OVERDUE,
]

const UNPAID_PERIOD_STATUS = {
  notIn: [PaymentPeriodStatus.COMPLETED, PaymentPeriodStatus.WAIVED],
}

const RECIPIENT_SELECT = {
  id: true,
  name: true,
  membership: { select: { membershipNumber: true } },
} as const

function mapUsers(
  rows: Array<{ id: string; name: string; membership: { membershipNumber: string | null } | null }>,
): AudienceRecipient[] {
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    memberNumber: u.membership?.membershipNumber ?? null,
  }))
}

async function expandDueObligationMemberIds(db: NotificationDb, asOf: string): Promise<string[]> {
  const cutoff = parseDateOnly(asOf)

  const [instalments, eajoPeriods, savingsPeriods] = await Promise.all([
    db.loanInstalment.findMany({
      where: {
        dueDate: { lte: cutoff },
        status: UNPAID_PERIOD_STATUS,
        loan: {
          status: { in: ACTIVE_LOAN_STATUSES },
          user: { role: UserRole.USER, isActive: true },
        },
      },
      include: { loan: { select: { userId: true } } },
    }),
    db.eAjoContributionPeriod.findMany({
      where: {
        dueDate: { lte: cutoff },
        status: UNPAID_PERIOD_STATUS,
        eajoMember: {
          status: EAjoMemberStatus.ACTIVE,
          group: { status: EAjoStatus.ACTIVE },
          user: { role: UserRole.USER, isActive: true },
        },
      },
      include: { eajoMember: { select: { userId: true } } },
    }),
    db.savingsPeriod.findMany({
      where: {
        dueDate: { lte: cutoff },
        status: UNPAID_PERIOD_STATUS,
        savings: {
          savingsType: SavingsType.REGULAR,
          status: SavingsStatus.ACTIVE,
          user: { role: UserRole.USER, isActive: true },
        },
      },
      include: { savings: { select: { userId: true } } },
    }),
  ])

  const periodIds = [...instalments, ...eajoPeriods, ...savingsPeriods].map((p) => p.id)
  const inReviewIds = new Set(
    periodIds.length === 0
      ? []
      : (
          await db.submissionTarget.findMany({
            where: {
              targetPeriodId: { in: periodIds },
              submission: { status: PaymentSubmissionStatus.SUBMITTED },
            },
            select: { targetPeriodId: true },
          })
        ).map((t) => t.targetPeriodId),
  )

  const memberIds = new Set<string>()

  for (const inst of instalments) {
    if (inReviewIds.has(inst.id)) continue
    if (instalmentOutstanding(inst).total.gt(0)) {
      memberIds.add(inst.loan.userId)
    }
  }

  for (const period of eajoPeriods) {
    if (inReviewIds.has(period.id)) continue
    if (getEAjoPeriodOutstanding(period).totalOutstanding.gt(0)) {
      memberIds.add(period.eajoMember.userId)
    }
  }

  for (const period of savingsPeriods) {
    if (inReviewIds.has(period.id)) continue
    if (toDecimal(period.amountDue).minus(toDecimal(period.amountPaid)).gt(0)) {
      memberIds.add(period.savings.userId)
    }
  }

  return [...memberIds]
}

/**
 * Expands a validated `AudienceSpec` into active, non-staff member recipients in deterministic ID order.
 */
export async function expandAudienceRecipients(
  db: NotificationDb,
  spec: AudienceSpec,
  options: { asOf?: string } = {},
): Promise<AudienceExpansionResult> {
  switch (spec.type) {
    case NotificationAudienceType.SPECIFIC_MEMBERS: {
      const uniqueIds = [...new Set(spec.memberIds)]
      if (uniqueIds.length === 0) return { recipients: [], excludedCount: 0 }
      const users = await db.user.findMany({
        where: { id: { in: uniqueIds }, role: UserRole.USER, isActive: true },
        select: RECIPIENT_SELECT,
        orderBy: { id: 'asc' },
      })
      return {
        recipients: mapUsers(users),
        excludedCount: uniqueIds.length - users.length,
      }
    }

    case NotificationAudienceType.ALL_ACTIVE_MEMBERS: {
      const users = await db.user.findMany({
        where: { role: UserRole.USER, isActive: true },
        select: RECIPIENT_SELECT,
        orderBy: { id: 'asc' },
      })
      return { recipients: mapUsers(users), excludedCount: 0 }
    }

    case NotificationAudienceType.APPROVED_MEMBERS: {
      const users = await db.user.findMany({
        where: {
          role: UserRole.USER,
          isActive: true,
          membership: { status: MembershipStatus.APPROVED },
        },
        select: RECIPIENT_SELECT,
        orderBy: { id: 'asc' },
      })
      return { recipients: mapUsers(users), excludedCount: 0 }
    }

    case NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS: {
      if (spec.eajoGroupId) {
        const group = await db.eAjoGroup.findUnique({
          where: { id: spec.eajoGroupId },
          select: { id: true, status: true },
        })
        if (!group) {
          throw new AppError('NOT_FOUND', 'The selected e-ajo group was not found.', { statusCode: 404 })
        }
      }
      const users = await db.user.findMany({
        where: {
          role: UserRole.USER,
          isActive: true,
          eAjoMembers: {
            some: {
              status: EAjoMemberStatus.ACTIVE,
              group: {
                status: EAjoStatus.ACTIVE,
                ...(spec.eajoGroupId ? { id: spec.eajoGroupId } : {}),
              },
            },
          },
        },
        select: RECIPIENT_SELECT,
        orderBy: { id: 'asc' },
      })
      return { recipients: mapUsers(users), excludedCount: 0 }
    }

    case NotificationAudienceType.MEMBERS_WITH_DUE_OBLIGATIONS: {
      const asOf = options.asOf ?? lagosToday()
      const ids = await expandDueObligationMemberIds(db, asOf)
      if (ids.length === 0) return { recipients: [], excludedCount: 0 }
      const users = await db.user.findMany({
        where: { id: { in: ids }, role: UserRole.USER, isActive: true },
        select: RECIPIENT_SELECT,
        orderBy: { id: 'asc' },
      })
      return { recipients: mapUsers(users), excludedCount: 0 }
    }
  }
}
