'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  AdminPermission,
  NotificationChannel,
  NotificationStatus,
  PolicyUpdateStatus,
} from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { AppError } from '@/lib/errors/app-error'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import {
  discardPolicyUpdateDraft,
  getPolicyUpdateDraftDetail,
  listPolicyUpdateDrafts,
  previewPolicyUpdateDraft,
  regeneratePolicyUpdateDraftCopy,
  retryPolicyUpdateEmail,
  sendPolicyUpdateDraft,
  sendPolicyUpdateTestEmail,
  updatePolicyUpdateDraft,
  type OpenPolicyDraftSummary,
  type PolicyUpdateDraftDetail,
  type PolicyUpdateDraftListItem,
  type SendPolicyUpdateResult,
} from '@/lib/services/policy-notice.service'
import type { CampaignPreviewResult } from '@/features/notification/campaigns/campaign.service'

/*
 * Policy-update draft & announcement server actions (P4-07, D-09).
 * Every action enforces `POLICY_NOTICES_MANAGE` on the server.
 * Nothing is ever sent automatically — sending requires `sendPolicyUpdateDraftAction` with explicit confirmation.
 */

const BASE = '/admin/policy-updates'

function revalidatePolicyUpdates(id?: string) {
  try {
    revalidatePath(BASE)
    if (id) revalidatePath(`${BASE}/${id}`)
    revalidatePath('/admin/loans/settings')
    revalidatePath('/admin/savings')
  } catch {
    // outside a Next.js request (tests)
  }
}

const statusSchema = z.enum([
  PolicyUpdateStatus.DRAFT,
  PolicyUpdateStatus.SENT,
  PolicyUpdateStatus.DISCARDED,
])
const channelSchema = z.enum([NotificationChannel.IN_APP, NotificationChannel.EMAIL])
const deliveryStatusSchema = z.enum([
  NotificationStatus.PENDING,
  NotificationStatus.SENT,
  NotificationStatus.DELIVERED,
  NotificationStatus.FAILED,
  NotificationStatus.READ,
])

export interface PolicyUpdatesOverview {
  items: PolicyUpdateDraftListItem[]
  total: number
  page: number
  totalPages: number
  openDraft: OpenPolicyDraftSummary | null
}

export const getPolicyUpdatesOverviewAction = async (
  input: { status?: PolicyUpdateStatus | null; page?: number } = {},
) => {
  try {
    await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        status: statusSchema.nullable().optional(),
        page: z.number().int().min(1).max(10_000).optional(),
      })
      .parse(input)

    const overview = await listPolicyUpdateDrafts({
      status: parsed.status ?? null,
      page: parsed.page ?? 1,
    })

    return {
      success: true as const,
      data: overview satisfies PolicyUpdatesOverview,
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getPolicyUpdatesOverviewAction',
      fallbackMessage: 'Failed to load policy updates.',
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

export const getPolicyUpdateDraftAction = async (input: {
  id: string
  page?: number
  channel?: NotificationChannel | null
  status?: NotificationStatus | null
}) => {
  try {
    await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        page: z.number().int().min(1).max(10_000).optional(),
        channel: channelSchema.nullable().optional(),
        status: deliveryStatusSchema.nullable().optional(),
      })
      .parse(input)

    const detail = await getPolicyUpdateDraftDetail(parsed.id, {
      deliveryPage: parsed.page,
      channel: parsed.channel ?? null,
      deliveryStatus: parsed.status ?? null,
    })
    if (!detail) {
      throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
    }

    return {
      success: true as const,
      data: detail satisfies PolicyUpdateDraftDetail,
    }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getPolicyUpdateDraftAction',
      fallbackMessage: 'Failed to load policy update draft.',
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

export const updatePolicyUpdateDraftAction = async (input: {
  id: string
  title: string
  bodyText: string
  templateId?: string | null
  expectedUpdatedAt?: string
}) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        title: z.string().min(1).max(200),
        bodyText: z.string().min(1).max(4000),
        templateId: z.string().uuid().nullable().optional(),
        expectedUpdatedAt: z.string().optional(),
      })
      .parse(input)

    const updated = await updatePolicyUpdateDraft({
      actor,
      draftId: parsed.id,
      title: parsed.title,
      bodyText: parsed.bodyText,
      templateId: parsed.templateId ?? null,
      expectedUpdatedAt: parsed.expectedUpdatedAt,
    })

    revalidatePolicyUpdates(parsed.id)
    return { success: true as const, data: updated }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'updatePolicyUpdateDraftAction',
      fallbackMessage: 'Failed to save draft changes.',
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

export const regeneratePolicyUpdateDraftAction = async (input: { id: string }) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z.object({ id: z.string().uuid() }).parse(input)
    const updated = await regeneratePolicyUpdateDraftCopy({ actor, draftId: parsed.id })
    revalidatePolicyUpdates(parsed.id)
    return { success: true as const, data: updated }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'regeneratePolicyUpdateDraftAction',
      fallbackMessage: 'Failed to regenerate draft text.',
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

export const previewPolicyUpdateDraftAction = async (input: {
  id: string
  title?: string
  bodyText?: string
  templateId?: string | null
}) => {
  try {
    await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        title: z.string().min(1).max(200).optional(),
        bodyText: z.string().min(1).max(4000).optional(),
        templateId: z.string().uuid().nullable().optional(),
      })
      .parse(input)

    const preview = await previewPolicyUpdateDraft({
      draftId: parsed.id,
      title: parsed.title,
      bodyText: parsed.bodyText,
      templateId: parsed.templateId,
    })
    return { success: true as const, data: preview satisfies CampaignPreviewResult }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'previewPolicyUpdateDraftAction',
      fallbackMessage: 'Failed to render policy update preview.',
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

export const sendPolicyUpdateTestAction = async (input: {
  id: string
  title?: string
  bodyText?: string
  templateId?: string | null
}) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        title: z.string().min(1).max(200).optional(),
        bodyText: z.string().min(1).max(4000).optional(),
        templateId: z.string().uuid().nullable().optional(),
      })
      .parse(input)

    const res = await sendPolicyUpdateTestEmail({
      actor,
      draftId: parsed.id,
      title: parsed.title,
      bodyText: parsed.bodyText,
      templateId: parsed.templateId,
    })
    if (!res.success) {
      throw new AppError('EMAIL_SEND_FAILED', res.error ?? 'Could not send test email.', { statusCode: 502 })
    }
    return { success: true as const, data: { notificationId: res.notificationId ?? null } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'sendPolicyUpdateTestAction',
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

export const sendPolicyUpdateDraftAction = async (input: {
  id: string
  title?: string
  bodyText?: string
  templateId?: string | null
  confirmed: boolean
  expectedRecipientCount?: number
  expectedUpdatedAt?: string
}) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        title: z.string().min(1).max(200).optional(),
        bodyText: z.string().min(1).max(4000).optional(),
        templateId: z.string().uuid().nullable().optional(),
        confirmed: z.boolean(),
        expectedRecipientCount: z.number().int().min(0).optional(),
        expectedUpdatedAt: z.string().datetime().optional(),
      })
      .parse(input)

    const result = await sendPolicyUpdateDraft({
      actor,
      draftId: parsed.id,
      title: parsed.title,
      bodyText: parsed.bodyText,
      templateId: parsed.templateId,
      confirmed: parsed.confirmed,
      expectedRecipientCount: parsed.expectedRecipientCount,
      expectedUpdatedAt: parsed.expectedUpdatedAt,
    })

    revalidatePolicyUpdates(parsed.id)
    return { success: true as const, data: result satisfies SendPolicyUpdateResult }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'sendPolicyUpdateDraftAction',
      fallbackMessage: 'Failed to send policy update announcement.',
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

export const discardPolicyUpdateDraftAction = async (input: {
  id: string
  reason?: string | null
}) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        id: z.string().uuid(),
        reason: z.string().max(500).nullable().optional(),
      })
      .parse(input)

    const result = await discardPolicyUpdateDraft({
      actor,
      draftId: parsed.id,
      reason: parsed.reason ?? null,
    })

    revalidatePolicyUpdates(parsed.id)
    return { success: true as const, data: result }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'discardPolicyUpdateDraftAction',
      fallbackMessage: 'Failed to discard policy update draft.',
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

export const retryPolicyUpdateEmailAction = async (input: {
  draftId: string
  notificationId: string
}) => {
  try {
    const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
    const parsed = z
      .object({
        draftId: z.string().uuid(),
        notificationId: z.string().uuid(),
      })
      .parse(input)

    const result = await retryPolicyUpdateEmail({
      actor,
      draftId: parsed.draftId,
      notificationId: parsed.notificationId,
    })
    if (!result.success) {
      throw new AppError('EMAIL_RETRY_FAILED', result.error ?? 'Retry did not succeed.', { statusCode: 502 })
    }

    revalidatePolicyUpdates(parsed.draftId)
    return { success: true as const, data: { notificationId: parsed.notificationId } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'retryPolicyUpdateEmailAction',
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
