'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAuthenticatedSession } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { AppError } from '@/lib/errors/app-error'
import {
  listInAppNotifications,
  markAllInAppNotificationsRead,
  markInAppNotificationRead,
} from '@/features/notification'

/*
 * In-app notification actions (P4-02). Every action works on the signed-in user's own
 * notifications only: the recipient id always comes from the live session, never the browser.
 */

function revalidateNotificationViews() {
  try {
    // The header badge lives in both dashboard layouts.
    revalidatePath('/admin', 'layout')
    revalidatePath('/dashboard', 'layout')
  } catch {
    // outside a Next.js request (tests)
  }
}

const listSchema = z.object({
  page: z.number().int().min(1).max(10_000).optional(),
  unreadOnly: z.boolean().optional(),
})

export const getMyNotificationsAction = async (input: { page?: number; unreadOnly?: boolean } = {}) => {
  try {
    const actor = await requireAuthenticatedSession()
    const data = listSchema.parse(input)
    const res = await listInAppNotifications(actor.id, data)
    return { success: true as const, data: res }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMyNotificationsAction',
      fallbackMessage: 'Failed to load notifications.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const markNotificationReadAction = async (notificationId: string) => {
  try {
    const actor = await requireAuthenticatedSession()
    const id = z.string().uuid().parse(notificationId)
    const ok = await markInAppNotificationRead(actor.id, id)
    if (!ok) throw new AppError('NOT_FOUND', 'Notification not found.', { statusCode: 404 })
    revalidateNotificationViews()
    return { success: true as const }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'markNotificationReadAction',
      fallbackMessage: 'Failed to update the notification.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const markAllNotificationsReadAction = async () => {
  try {
    const actor = await requireAuthenticatedSession()
    const count = await markAllInAppNotificationsRead(actor.id)
    revalidateNotificationViews()
    return { success: true as const, data: { count } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'markAllNotificationsReadAction',
      fallbackMessage: 'Failed to update notifications.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
