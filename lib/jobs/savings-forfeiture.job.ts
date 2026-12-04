/**
 * Regular-savings lateness (P3-03, §2.5, §2.6): marks unpaid periods OVERDUE after their due
 * date and forfeits the interest of a period still unpaid at the end of day +7 (value dates,
 * review shield A-11). Idempotent and catch-up safe. P3-06 wires this into recalculateLateness();
 * P4-04 still runs it daily because it also covers MATURED plans, which the penalty job skips.
 */
import { prisma } from '@/lib/prisma'
import { PaymentPeriodStatus, SavingsStatus, SavingsType } from '@/generated/prisma/enums'
import { lockMembers } from '@/lib/db/concurrency'
import { addDays, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import {
  recalculateSavingsPeriodForfeiture,
  refreshSavingsPeriodStatus,
} from '@/lib/services/savings.service'
import { savingsMemberScope, type SavingsJobOptions } from '@/lib/jobs/savings-expiry.job'
import { forEachInBatches, idAfter } from '@/lib/jobs/batch'

export async function runSavingsForfeitureJob(options: SavingsJobOptions = {}) {
  const db = options.db ?? prisma
  const asOf = options.asOf ?? lagosToday()
  const forfeitBoundary = addDays(asOf, -8)
  let examined = 0
  let forfeited = 0
  // Each period is evaluated on its own, so the order (id, for a stable cursor) does not matter.
  const { nextCursor } = await forEachInBatches(
    options,
    (after, take) =>
      db.savingsPeriod.findMany({
        where: {
          dueDate: { lt: parseDateOnly(asOf) },
          status: { notIn: [PaymentPeriodStatus.COMPLETED, PaymentPeriodStatus.WAIVED] },
          savings: {
            savingsType: SavingsType.REGULAR,
            status: { in: [SavingsStatus.ACTIVE, SavingsStatus.MATURED] },
            ...savingsMemberScope(options),
          },
          ...idAfter(after),
        },
        select: { id: true, dueDate: true, savings: { select: { userId: true } } },
        orderBy: { id: 'asc' },
        take,
      }),
    async (p) => {
      examined++
      await db.$transaction(async (tx) => {
        await lockMembers(tx, [p.savings.userId])
        if (p.dueDate.getTime() <= forfeitBoundary.getTime()) {
          const state = await recalculateSavingsPeriodForfeiture(tx, p.id, asOf)
          if (state === 'FORFEITED') forfeited += 1
        }
        await refreshSavingsPeriodStatus(tx, p.id, asOf)
      })
    },
  )
  return { asOf, examined, forfeited, nextCursor }
}
