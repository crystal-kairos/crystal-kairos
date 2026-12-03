import { prisma } from '@/lib/prisma'
import { LoanStatus } from '@/generated/prisma/enums'
import { expireLoanOffer } from '@/lib/services/loans.service'
import { forEachInBatches, idAfter, type JobBatchOptions } from '@/lib/jobs/batch'

/**
 * Expires loan offers (APPROVED / AWAITING_RECONSENT) whose acceptance window
 * passed, releasing their guarantee reservations (§2.7: "a declined or expired
 * offer releases any reservation").
 *
 * Pure job function for P4-04's registry: idempotent (each loan moves at most
 * once, via a conditional transition), catch-up by date (anything expired
 * before `now` is handled, however long the scheduler was down), chunked.
 */
export async function runLoanOfferExpiryJob(params: { now?: Date; batchSize?: number } & JobBatchOptions = {}) {
  const now = params.now ?? new Date()
  let expired = 0
  const { nextCursor } = await forEachInBatches(
    { afterId: params.afterId, limit: params.limit, pageSize: params.batchSize ?? 100 },
    (after, take) =>
      prisma.loan.findMany({
        where: {
          status: { in: [LoanStatus.APPROVED, LoanStatus.AWAITING_RECONSENT] },
          offerExpiresAt: { lt: now },
          ...(params.memberIds ? { userId: { in: params.memberIds } } : {}),
          ...idAfter(after),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take,
      }),
    async ({ id }) => {
      try {
        const done = await prisma.$transaction((tx) => expireLoanOffer(tx, id, now))
        if (done) expired++
      } catch (error) {
        // The member accepted (or staff acted) at the same moment: nothing to expire.
        if ((error as { code?: string })?.code !== 'STALE_STATE') throw error
      }
    },
  )
  return { expired, nextCursor }
}
