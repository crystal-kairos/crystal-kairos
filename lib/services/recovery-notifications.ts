/**
 * Recovery notices (P3-06B), delivered through the P4-02 outbox: one in-app and one email
 * notification per recipient. Sent after the transaction commits; a delivery failure never undoes
 * the recovery step.
 */
import { NotificationEventType } from '@/generated/prisma/enums'
import { notify } from '@/features/notification/notification.service'
import type { RecoveryNotice } from '@/lib/services/recovery.service'

export type RecoveryNotifier = (notice: RecoveryNotice, triggeredBy?: string | null) => Promise<void>

export const emailRecoveryNotice: RecoveryNotifier = async (notice, triggeredBy) => {
  await notify({
    event: notice.event ? NotificationEventType[notice.event] : NotificationEventType.CUSTOM,
    recipientIds: [notice.recipientId],
    title: notice.subject,
    message: notice.message,
    link: notice.link,
    dedupeKey: notice.dedupeKey,
    triggeredBy: triggeredBy ?? null,
  })
}

export async function deliverRecoveryNotices(
  notices: RecoveryNotice[],
  triggeredBy?: string | null,
  notify: RecoveryNotifier = emailRecoveryNotice,
) {
  for (const n of notices) await notify(n, triggeredBy)
}
