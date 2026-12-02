/**
 * Best-effort recovery notices (P3-06B). Uses only the public API of features/notification
 * (P4-02 adds in-app delivery and recipient-specific templates behind the same call).
 * Sent after the transaction commits; a delivery failure never undoes the recovery step.
 */
import { prisma } from '@/lib/prisma'
import { NotificationEventType } from '@/generated/prisma/enums'
import { sendEmail } from '@/features/notification'
import type { RecoveryNotice } from '@/lib/services/recovery.service'

export type RecoveryNotifier = (notice: RecoveryNotice, triggeredBy?: string | null) => Promise<void>

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

export const emailRecoveryNotice: RecoveryNotifier = async (notice, triggeredBy) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: notice.recipientId },
      select: { email: true, name: true },
    })
    if (!user?.email) return
    await sendEmail({
      to: user.email,
      subject: notice.subject,
      html: `<p>Dear ${escapeHtml(user.name)},</p><p>${escapeHtml(notice.message)}</p><p>Crystal Kairos</p>`,
      recipientId: notice.recipientId,
      type: NotificationEventType.CUSTOM,
      ...(triggeredBy ? { triggeredBy } : {}),
    })
  } catch (error) {
    console.error('Recovery notice could not be sent', {
      recipientId: notice.recipientId,
      subject: notice.subject,
      error: (error as Error)?.message,
    })
  }
}

export async function deliverRecoveryNotices(
  notices: RecoveryNotice[],
  triggeredBy?: string | null,
  notify: RecoveryNotifier = emailRecoveryNotice,
) {
  for (const n of notices) await notify(n, triggeredBy)
}
