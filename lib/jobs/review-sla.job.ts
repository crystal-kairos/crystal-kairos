/**
 * Payment review SLA (P3-07). Receipts still waiting for review longer than
 * `paymentReviewSlaHours` (default 48) are flagged: one `PAYMENT.REVIEW_SLA_BREACHED` audit event
 * per receipt, written the first time a run finds it late. The queue itself shows ageing live;
 * this job leaves a durable record (and is where P4-02 will hook a staff reminder).
 * Idempotent and catch-up safe. The scheduler/registry is P4-04.
 */
import { prisma } from '@/lib/prisma'
import { PaymentSubmissionStatus } from '@/generated/prisma/enums'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'

export interface ReviewSlaJobOptions {
  now?: Date
  db?: typeof prisma
}

export async function runReviewSlaJob(options: ReviewSlaJobOptions = {}) {
  const db = options.db ?? prisma
  const now = options.now ?? new Date()
  const slaHours = await getSocietySetting('paymentReviewSlaHours')
  const cutoff = new Date(now.getTime() - slaHours * 3_600_000)

  const late = await db.paymentSubmission.findMany({
    where: { status: PaymentSubmissionStatus.SUBMITTED, submittedAt: { lte: cutoff } },
    select: { id: true, submissionNumber: true, memberId: true, submittedAt: true },
    orderBy: { submittedAt: 'asc' },
  })
  if (late.length === 0) return { slaHours, late: 0, newlyFlagged: 0, submissionIds: [] as string[] }

  const alreadyFlagged = new Set(
    (
      await db.auditEvent.findMany({
        where: {
          action: AuditAction.PAYMENT_REVIEW_SLA_BREACHED,
          entityType: 'PaymentSubmission',
          entityId: { in: late.map((l) => l.id) },
        },
        select: { entityId: true },
      })
    ).map((e) => e.entityId),
  )

  const flagged: string[] = []
  for (const s of late) {
    if (alreadyFlagged.has(s.id)) continue
    await recordAuditEvent({
      actorId: null,
      affectedUserId: s.memberId,
      action: AuditAction.PAYMENT_REVIEW_SLA_BREACHED,
      entityType: 'PaymentSubmission',
      entityId: s.id,
      outcome: AuditOutcome.PENDING,
      metadata: {
        submissionNumber: s.submissionNumber,
        submittedAt: s.submittedAt.toISOString(),
        slaHours,
        hoursWaiting: Math.floor((now.getTime() - s.submittedAt.getTime()) / 3_600_000),
      },
    })
    flagged.push(s.id)
  }
  return { slaHours, late: late.length, newlyFlagged: flagged.length, submissionIds: flagged }
}
