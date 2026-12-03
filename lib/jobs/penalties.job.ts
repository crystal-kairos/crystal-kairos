import { prisma } from '@/lib/prisma'
import {
  EAjoMemberStatus,
  EAjoStatus,
  LoanStatus,
  SavingsStatus,
  SavingsType,
} from '@/generated/prisma/enums'
import { lagosToday, parseDateOnly, toLagosDateString } from '@/lib/domain/dates'
import { recalculateLateness } from '@/lib/services/lateness.service'
import {
  forEachInBatches,
  idAfter,
  parsePhasedCursor,
  type JobBatchOptions,
  type JobBatchResult,
} from '@/lib/jobs/batch'

export interface PenaltiesJobOptions extends JobBatchOptions {
  asOf?: Date | string
  batchSize?: number
  actorId?: string | null
}

export interface PenaltiesJobSummary extends JobBatchResult {
  asOf: string
  loansProcessed: number
  eajoMembersProcessed: number
  savingsPlansProcessed: number
  accrualsCreated: number
  accrualsReversed: number
  forfeitedPeriodsCount: number
  unforfeitedPeriodsCount: number
  eligibleForRecoveryLoanIds: string[]
}

const PHASES = ['LOAN', 'EAJO', 'SAVINGS'] as const

/**
 * Catch-up, idempotent daily penalty and forfeiture job (§2.2, §2.5, §2.8, §2.9, P3-06).
 * Evaluates all active/overdue loans, active E-Ajo participations, and active regular savings plans
 * in chunks up to `asOf` (defaults to `lagosToday()`).
 *
 * P4-04: `afterId`/`limit` bound one call (cursor `LOAN:<id>`, `EAJO:<id>`, `SAVINGS:<id>`);
 * `nextCursor` is null once all three phases are done.
 */
export async function runPenaltiesJob(
  options: PenaltiesJobOptions = {},
): Promise<PenaltiesJobSummary> {
  const asOfStr = options.asOf
    ? toLagosDateString(parseDateOnly(options.asOf))
    : lagosToday()
  const pageSize = options.batchSize ?? 50
  const actorId = options.actorId ?? null
  const members = options.memberIds ? { in: options.memberIds } : undefined

  const summary: PenaltiesJobSummary = {
    asOf: asOfStr,
    loansProcessed: 0,
    eajoMembersProcessed: 0,
    savingsPlansProcessed: 0,
    accrualsCreated: 0,
    accrualsReversed: 0,
    forfeitedPeriodsCount: 0,
    unforfeitedPeriodsCount: 0,
    eligibleForRecoveryLoanIds: [],
    nextCursor: null,
  }

  const fetchers: Record<(typeof PHASES)[number], (after: string | undefined, take: number) => Promise<{ id: string }[]>> = {
    // 1. Active/overdue loans
    LOAN: (after, take) =>
      prisma.loan.findMany({
        where: {
          status: { in: [LoanStatus.DISBURSED, LoanStatus.ACTIVE, LoanStatus.OVERDUE] },
          ...(members ? { userId: members } : {}),
          ...idAfter(after),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take,
      }),
    // 2. Active E-Ajo participations
    EAJO: (after, take) =>
      prisma.eAjoMember.findMany({
        where: {
          status: EAjoMemberStatus.ACTIVE,
          group: { status: EAjoStatus.ACTIVE },
          ...(members ? { userId: members } : {}),
          ...idAfter(after),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take,
      }),
    // 3. Active regular savings plans
    SAVINGS: (after, take) =>
      prisma.savings.findMany({
        where: {
          savingsType: SavingsType.REGULAR,
          status: SavingsStatus.ACTIVE,
          ...(members ? { userId: members } : {}),
          ...idAfter(after),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take,
      }),
  }

  const start = parsePhasedCursor(options.afterId, PHASES)
  let remaining = options.limit ?? Number.POSITIVE_INFINITY

  for (let pi = start.phaseIndex; pi < PHASES.length; pi++) {
    const phase = PHASES[pi]
    const res = await forEachInBatches(
      { afterId: pi === start.phaseIndex ? start.afterId : undefined, limit: remaining, pageSize },
      fetchers[phase],
      async ({ id }) => {
        const r = await recalculateLateness({ obligationType: phase, obligationId: id, asOf: asOfStr, actorId })
        if (phase === 'LOAN') {
          summary.loansProcessed++
          if (r.eligibleForRecovery) summary.eligibleForRecoveryLoanIds.push(id)
        } else if (phase === 'EAJO') {
          summary.eajoMembersProcessed++
        } else {
          summary.savingsPlansProcessed++
          summary.forfeitedPeriodsCount += r.forfeitedPeriodsCount
          summary.unforfeitedPeriodsCount += r.unforfeitedPeriodsCount
        }
        if (phase !== 'SAVINGS') {
          summary.accrualsCreated += r.accrualsCreated
          summary.accrualsReversed += r.accrualsReversed
        }
      },
    )
    remaining -= res.handled
    if (res.nextCursor !== null) {
      summary.nextCursor = `${phase}:${res.nextCursor}`
      return summary
    }
  }
  return summary
}
