/**
 * Reversal notices (P3-09, delivered through the P4-02 outbox). Sent after the reversal
 * transaction commits; `notify` never throws, so a delivery problem never undoes the reversal.
 * Each notice becomes one in-app and one email notification (catalogue `REVERSAL_PERFORMED`).
 */
import { NotificationEventType } from '@/generated/prisma/enums'
import { notify } from '@/features/notification/notification.service'
import type { ReversalNotice } from '@/lib/services/reversal.service'

export type ReversalNotifier = (notice: ReversalNotice, triggeredBy?: string | null) => Promise<void>

export const outboxReversalNotice: ReversalNotifier = async (notice, triggeredBy) => {
  await notify({
    event: NotificationEventType.REVERSAL_PERFORMED,
    recipientIds: [notice.recipientId],
    title: notice.subject,
    message: notice.message,
    link: { member: notice.memberPath ?? '' },
    ...(notice.dedupeKey ? { dedupeKey: notice.dedupeKey } : {}),
    triggeredBy: triggeredBy ?? null,
  })
}

export async function deliverReversalNotices(
  notices: ReversalNotice[],
  triggeredBy?: string | null,
  notify: ReversalNotifier = outboxReversalNotice,
) {
  for (const n of notices) await notify(n, triggeredBy)
}
