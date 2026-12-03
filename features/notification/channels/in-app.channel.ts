/**
 * In-app channel (P4-02): a user's own notification list, unread count and read marking. Every
 * query is scoped to the recipient id the caller passes — callers pass the *authenticated*
 * user's id, never an id from the browser.
 */
import { prisma } from '@/lib/prisma'
import { NotificationChannel } from '@/generated/prisma/enums'
import type { NotificationEventType } from '@/generated/prisma/enums'
import { getCatalogueEntry } from '../catalogue'
import { isSafeInternalPath } from '../rules'

export interface InAppNotificationItem {
  id: string
  event: NotificationEventType
  label: string
  title: string
  message: string
  linkPath: string | null
  createdAt: string
  readAt: string | null
}

export const IN_APP_PAGE_SIZE = 20

export async function countUnreadInApp(recipientId: string): Promise<number> {
  return prisma.notification.count({
    where: { recipientId, channel: NotificationChannel.IN_APP, readAt: null },
  })
}

export async function listInAppNotifications(
  recipientId: string,
  options: { page?: number; pageSize?: number; unreadOnly?: boolean } = {},
): Promise<{ items: InAppNotificationItem[]; total: number; unread: number; page: number; pageSize: number }> {
  const pageSize = Math.min(Math.max(options.pageSize ?? IN_APP_PAGE_SIZE, 1), 100)
  const page = Math.max(1, Math.floor(options.page ?? 1))
  const where = {
    recipientId,
    channel: NotificationChannel.IN_APP,
    ...(options.unreadOnly ? { readAt: null } : {}),
  }
  const [rows, total, unread] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, type: true, title: true, subject: true, body: true, linkPath: true, createdAt: true, readAt: true },
    }),
    prisma.notification.count({ where }),
    countUnreadInApp(recipientId),
  ])
  return {
    items: rows.map((r) => ({
      id: r.id,
      event: r.type,
      label: getCatalogueEntry(r.type)?.label ?? 'Notification',
      title: r.title ?? r.subject ?? 'Notification',
      message: r.body,
      linkPath: isSafeInternalPath(r.linkPath) ? r.linkPath : null,
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt ? r.readAt.toISOString() : null,
    })),
    total,
    unread,
    page,
    pageSize,
  }
}

/**
 * Marks one of the recipient's own in-app notifications as read. Returns false when no such
 * notification belongs to the recipient (another user's id behaves exactly like a missing one).
 * Marking an already-read notification again is a no-op that returns true.
 */
export async function markInAppNotificationRead(recipientId: string, notificationId: string, now = new Date()) {
  const owned = await prisma.notification.findFirst({
    where: { id: notificationId, recipientId, channel: NotificationChannel.IN_APP },
    select: { id: true, readAt: true },
  })
  if (!owned) return false
  if (!owned.readAt) {
    await prisma.notification.updateMany({
      where: { id: owned.id, recipientId, channel: NotificationChannel.IN_APP, readAt: null },
      data: { readAt: now },
    })
  }
  return true
}

export async function markAllInAppNotificationsRead(recipientId: string, now = new Date()): Promise<number> {
  const res = await prisma.notification.updateMany({
    where: { recipientId, channel: NotificationChannel.IN_APP, readAt: null },
    data: { readAt: now },
  })
  return res.count
}
