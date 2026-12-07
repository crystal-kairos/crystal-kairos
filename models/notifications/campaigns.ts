'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  AdminPermission,
  NotificationCampaignCategory,
  NotificationCampaignStatus,
  NotificationChannel,
} from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { AppError } from '@/lib/errors/app-error'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  cancelScheduledCampaign,
  getCampaignDetail,
  listActiveEAjoGroupsForPicker,
  listBroadcastTemplates,
  listCampaigns,
  previewCampaign,
  retryCampaignEmail,
  scheduleCampaign,
  searchActiveMembersForPicker,
  sendCampaignNow,
  sendCampaignTest,
  type CampaignDetail,
  type CampaignListItem,
  type CampaignPreviewResult,
} from '@/features/notification/campaigns/campaign.service'
import { audienceSpecSchema } from '@/features/notification/campaigns/rules'
import type { AudienceRecipient } from '@/features/notification/campaigns/audience'

/*
 * Custom and bulk notification actions (P4-05).
 * Every action enforces `NOTIFICATIONS_MANAGE` on the server; client-supplied audience specs
 * are strictly validated against defined filter types (never arbitrary SQL/filter JSON).
 * "Send now" and "Schedule campaign" are intentionally separate actions.
 */

const BASE = '/admin/notifications/broadcasts'

function revalidateBroadcasts(id?: string) {
  try {
    revalidatePath(BASE)
    if (id) revalidatePath(`${BASE}/${id}`)
  } catch {
    // outside a Next.js request (tests)
  }
}

const channelSchema = z.enum([NotificationChannel.IN_APP, NotificationChannel.EMAIL])
const categorySchema = z.enum([
  NotificationCampaignCategory.ANNOUNCEMENT,
  NotificationCampaignCategory.ESSENTIAL,
])
const campaignStatusSchema = z.enum(
  Object.values(NotificationCampaignStatus) as [NotificationCampaignStatus, ...NotificationCampaignStatus[]],
)

const draftSchema = z.object({
  audience: audienceSpecSchema,
  channels: z.array(channelSchema).min(1, 'Select at least one delivery channel.'),
  category: categorySchema.optional(),
  title: z.string().min(1).max(200),
  message: z.string().min(1).max(4000),
  memberLinkPath: z.string().max(100).nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
  eventDedupeKey: z.string().max(120).nullable().optional(),
})

const sendNowSchema = draftSchema.extend({
  confirmed: z.boolean().optional(),
  expectedRecipientCount: z.number().int().min(0).optional(),
})

const scheduleSchema = draftSchema.extend({
  scheduledFor: z.string().min(1, 'Choose a date and time to schedule.'),
  confirmed: z.boolean().optional(),
  expectedRecipientCount: z.number().int().min(0).optional(),
})

export interface BroadcastsOverview {
  campaigns: CampaignListItem[]
  total: number
  page: number
  totalPages: number
  eajoGroups: Array<{ id: string; title: string; activeParticipantCount: number }>
  templates: Array<{ id: string; name: string; isSystem: boolean }>
}

export const getBroadcastsOverviewAction = async (
  input: { status?: NotificationCampaignStatus | null; page?: number } = {},
) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const parsed = z
      .object({
        status: campaignStatusSchema.nullable().optional(),
        page: z.number().int().min(1).max(10_000).optional(),
      })
      .parse(input)

    const [list, eajoGroups, templates] = await Promise.all([
      listCampaigns({ status: parsed.status ?? null, page: parsed.page ?? 1 }),
      listActiveEAjoGroupsForPicker(),
      listBroadcastTemplates(),
    ])

    return {
      success: true as const,
      data: {
        campaigns: list.items,
        total: list.total,
        page: list.page,
        totalPages: list.totalPages,
        eajoGroups,
        templates,
      } satisfies BroadcastsOverview,
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getBroadcastsOverviewAction',
      fallbackMessage: 'Failed to load custom notifications.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

export const getCampaignDetailAction = async (input: {
  id: string
  page?: number
  channel?: NotificationChannel | null
  status?: string | null
}) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        page: z.number().int().min(1).max(10_000).optional(),
        channel: channelSchema.nullable().optional(),
        status: z.enum(['PENDING', 'SENT', 'DELIVERED', 'FAILED', 'READ']).nullable().optional(),
      })
      .parse(input)

    const detail = await getCampaignDetail(parsed.id, {
      page: parsed.page,
      channel: parsed.channel ?? null,
      status: (parsed.status ?? null) as never,
    })
    if (!detail) {
      throw new AppError('NOT_FOUND', 'Notification campaign not found.', { statusCode: 404 })
    }
    return { success: true as const, data: detail satisfies CampaignDetail }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getCampaignDetailAction',
      fallbackMessage: 'Failed to load campaign details.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

export const searchMembersForNotificationAction = async (input: { query?: string } = {}) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const { query } = z.object({ query: z.string().max(100).optional() }).parse(input)
    const members = await searchActiveMembersForPicker(query ?? '')
    return { success: true as const, data: members satisfies AudienceRecipient[] }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'searchMembersForNotificationAction',
      fallbackMessage: 'Failed to search members.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Previews matching recipient count, sample recipients, and rendered email / in-app copy. */
export const previewCustomNotificationAction = async (input: z.input<typeof draftSchema>) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = draftSchema.parse(input)
    const preview = await previewCampaign({
      audience: data.audience,
      channels: data.channels,
      category: data.category,
      title: data.title,
      message: data.message,
      memberLinkPath: data.memberLinkPath ?? null,
      templateId: data.templateId ?? null,
      eventDedupeKey: data.eventDedupeKey ?? null,
    })
    return { success: true as const, data: preview satisfies CampaignPreviewResult }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'previewCustomNotificationAction',
      fallbackMessage: 'Failed to preview the audience and message.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Sends a single preview email of the draft to the signed-in admin's own email address. */
export const sendCustomNotificationTestAction = async (input: {
  title: string
  message: string
  memberLinkPath?: string | null
  templateId?: string | null
  channels?: NotificationChannel[]
}) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z
      .object({
        title: z.string().min(1).max(200),
        message: z.string().min(1).max(4000),
        memberLinkPath: z.string().max(100).nullable().optional(),
        templateId: z.string().uuid().nullable().optional(),
        channels: z.array(channelSchema).optional(),
      })
      .parse(input)

    const res = await sendCampaignTest({
      actor,
      title: data.title,
      message: data.message,
      memberLinkPath: data.memberLinkPath ?? null,
      templateId: data.templateId ?? null,
      channels: data.channels,
    })
    if (!res.success) {
      throw new AppError('EXTERNAL_SERVICE_ERROR', 'The test email could not be sent. Try again later.')
    }
    return { success: true as const, data: { notificationId: res.notificationId ?? null } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'sendCustomNotificationTestAction',
      fallbackMessage: 'Failed to send test email.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Immediate send ("Send now"): creates per-recipient notification records right away. */
export const sendCustomNotificationNowAction = async (input: z.input<typeof sendNowSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = sendNowSchema.parse(input)
    const res = await sendCampaignNow({
      actor,
      draft: {
        audience: data.audience,
        channels: data.channels,
        category: data.category,
        title: data.title,
        message: data.message,
        memberLinkPath: data.memberLinkPath ?? null,
        templateId: data.templateId ?? null,
        eventDedupeKey: data.eventDedupeKey ?? null,
      },
      confirmed: data.confirmed,
      expectedRecipientCount: data.expectedRecipientCount,
    })
    revalidateBroadcasts(res.campaignId)
    return {
      success: true as const,
      data: {
        campaignId: res.campaignId,
        recipientCount: res.recipientCount,
        enqueuedInAppCount: res.enqueuedInAppCount,
        enqueuedEmailCount: res.enqueuedEmailCount,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'sendCustomNotificationNowAction',
      fallbackMessage: 'Failed to send the notification.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Scheduled send ("Schedule campaign"): queues for a future time; cancellable before dispatch. */
export const scheduleCustomNotificationAction = async (input: z.input<typeof scheduleSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = scheduleSchema.parse(input)
    const scheduledFor = new Date(data.scheduledFor)
    const res = await scheduleCampaign({
      actor,
      draft: {
        audience: data.audience,
        channels: data.channels,
        category: data.category,
        title: data.title,
        message: data.message,
        memberLinkPath: data.memberLinkPath ?? null,
        templateId: data.templateId ?? null,
        eventDedupeKey: data.eventDedupeKey ?? null,
      },
      scheduledFor,
      confirmed: data.confirmed,
      expectedRecipientCount: data.expectedRecipientCount,
    })
    revalidateBroadcasts(res.campaignId)
    return {
      success: true as const,
      data: {
        campaignId: res.campaignId,
        scheduledFor: res.scheduledFor.toISOString(),
        estimatedRecipientCount: res.estimatedRecipientCount,
      },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'scheduleCustomNotificationAction',
      fallbackMessage: 'Failed to schedule the notification.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Cancels an unsent scheduled campaign before it dispatches. */
export const cancelScheduledCampaignAction = async (input: { campaignId: string; reason?: string | null }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z
      .object({
        campaignId: z.string().uuid(),
        reason: z.string().max(500).nullable().optional(),
      })
      .parse(input)
    const res = await cancelScheduledCampaign({
      actor,
      campaignId: data.campaignId,
      reason: data.reason,
    })
    revalidateBroadcasts(data.campaignId)
    return {
      success: true as const,
      data: { campaignId: res.campaignId, cancelledAt: res.cancelledAt.toISOString() },
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'cancelScheduledCampaignAction',
      fallbackMessage: 'Failed to cancel the scheduled notification.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/** Retries a single failed email notification row within a campaign. */
export const retryCampaignEmailAction = async (input: { campaignId: string; notificationId: string }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z
      .object({ campaignId: z.string().uuid(), notificationId: z.string().uuid() })
      .parse(input)
    const res = await retryCampaignEmail({
      actor,
      campaignId: data.campaignId,
      notificationId: data.notificationId,
    })
    revalidateBroadcasts(data.campaignId)
    return { success: true as const, data: { delivered: res.success, error: res.error ?? null } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'retryCampaignEmailAction',
      fallbackMessage: 'Failed to retry email delivery.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
