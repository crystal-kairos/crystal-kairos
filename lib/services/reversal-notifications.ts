/**
 * Best-effort reversal notices (P3-09). Uses only the public API of features/notification
 * (P4-02 adds in-app delivery and templates behind the same call). Sent after the transaction
 * commits; a delivery failure never undoes the reversal.
 */
import { prisma } from '@/lib/prisma'
import { NotificationEventType } from '@/generated/prisma/enums'
import { sendEmail } from '@/features/notification'
import type { ReversalNotice } from '@/lib/services/reversal.service'

export type ReversalNotifier = (notice: ReversalNotice, triggeredBy?: string | null) => Promise<void>

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

export const emailReversalNotice: ReversalNotifier = async (notice, triggeredBy) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: notice.recipientId }, select: { email: true, name: true } })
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
    console.error('Reversal notice could not be sent', {
      recipientId: notice.recipientId,
      subject: notice.subject,
      error: (error as Error)?.message,
    })
  }
}

export async function deliverReversalNotices(
  notices: ReversalNotice[],
  triggeredBy?: string | null,
  notify: ReversalNotifier = emailReversalNotice,
) {
  for (const n of notices) await notify(n, triggeredBy)
}
