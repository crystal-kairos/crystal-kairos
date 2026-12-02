/**
 * Member notices for savings workflows (P3-03, delivered through the P4-02 outbox: in-app and
 * email, one row per recipient). Called after the transaction commits; a delivery failure never
 * undoes the financial change.
 */
import { NotificationEventType } from '@/generated/prisma/enums'
import { notify } from '@/features/notification/notification.service'
import type { SavingsNotice } from '@/lib/services/savings.service'

export type SavingsNotifier = (notice: SavingsNotice) => Promise<void>

export const emailSavingsNotice: SavingsNotifier = async (notice) => {
  await notify({
    event: notice.event ? NotificationEventType[notice.event] : NotificationEventType.CUSTOM,
    recipientIds: [notice.memberId],
    title: notice.subject,
    message: notice.message,
    link: { member: notice.savingsId ? `savings/${notice.savingsId}` : 'savings' },
    dedupeKey: notice.event && notice.savingsId ? `${notice.event.toLowerCase()}:${notice.savingsId}` : undefined,
  })
}

export async function deliverSavingsNotices(notices: SavingsNotice[], notify: SavingsNotifier = emailSavingsNotice) {
  for (const n of notices) await notify(n)
}
