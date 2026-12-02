/**
 * Payment review SLA (P3-07). Receipts still waiting for review longer than
 * `paymentReviewSlaHours` (default 48) are flagged: one `PAYMENT.REVIEW_SLA_BREACHED` audit event
 * per receipt, written the first time a run finds it late. The queue itself shows ageing live;
 * this job leaves a durable record and (P4-02) sends receipt reviewers one reminder per run that
 * flags new receipts (in-app and email).
 * Idempotent and catch-up safe. The scheduler/registry is P4-04.
 */
import { prisma } from '@/lib/prisma'
import { NotificationEventType, PaymentSubmissionStatus } from '@/generated/prisma/enums'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { notify } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'
import { REVIEW_QUEUE_PERMISSIONS } from '@/lib/services/payment-review.service'

export interface ReviewSlaJobOptions {
  now?: Date
  db?: typeof prisma
  /** Send the staff reminder (default true). */
  notify?: boolean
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
  if (flagged.length > 0 && options.notify !== false) {
    const staffIds = await getStaffRecipientIds(REVIEW_QUEUE_PERMISSIONS, db)
    await notify({
      event: NotificationEventType.PAYMENT_REVIEW_OVERDUE,
      recipientIds: staffIds,
      title: 'Receipts waiting too long',
      message:
        `${flagged.length} receipt(s) have now waited more than ${slaHours} hours for review ` +
        `(${late.length} in total are over the limit). Members are not charged late penalties while their receipt is in review, ` +
        'but please review them soon.',
      link: { staff: '/admin/verification' },
      dedupeKey: `review-sla:${flagged[0]}`,
    })
  }
  return { slaHours, late: late.length, newlyFlagged: flagged.length, submissionIds: flagged }
}
