/**
 * Controlled custom and bulk notification campaigns (P4-05).
 * Server-only module (never 'use server': actions in `models/notifications/campaigns.ts` enforce
 * `NOTIFICATIONS_MANAGE` before calling these).
 *
 * Also exposes `sendBulkMemberNotification` so P4-07 (policy-update announcements) can reuse the
 * exact same batched, per-recipient, idempotent delivery pipeline.
 */
import type { Prisma } from '@/generated/prisma/client'
import {
  EAjoMemberStatus,
  EAjoStatus,
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationCampaignStatus,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import type { StaffActor } from '@/lib/authz/guards'
import { AuditAction, recordAuditEvent } from '@/lib/services/audit.service'
import { toLagosDateString } from '@/lib/domain/dates'
import { safeErrorSummary } from '@/lib/jobs/error-summary'
import { idAfter, type JobBatchOptions, type JobBatchResult } from '@/lib/jobs/batch'
import { getCatalogueEntry } from '../catalogue'
import { enqueueNotifications } from '../notification.service'
import { retryNotification, sendEmail } from '../channels/email.channel'
import {
  assertCampaignTemplateCompatible,
  getAppBaseUrl,
  renderResolvedTemplate,
  resolveTemplateForNotification,
} from '../templates/template.service'
import { expandAudienceRecipients, type AudienceRecipient } from './audience'
import {
  type AudienceSpec,
  CAMPAIGN_BATCH_SIZE,
  CAMPAIGN_LIMITS,
  PREVIEW_SAMPLE_SIZE,
  campaignDedupeKey,
  chunkArray,
  deserializeAudienceSpec,
  isAllowedMemberLinkPath,
  normalizeAudienceSpec,
  normalizeCampaignChannels,
  normalizeEventDedupeKey,
  requiresLargeSendConfirmation,
  serializeAudienceParams,
  validateScheduleTime,
} from './rules'

const INLINE_DISPATCH_MAX_RECIPIENTS = 25
const IN_APP_NOTICE = 'You can also see this message under Notifications when you sign in.'

export interface CampaignDraftInput {
  audience: AudienceSpec
  channels: NotificationChannel[]
  category?: NotificationCampaignCategory
  title: string
  message: string
  memberLinkPath?: string | null
  templateId?: string | null
  eventDedupeKey?: string | null
  eventType?: NotificationEventType
}

interface ValidatedCampaignDraft {
  eventType: NotificationEventType
  category: NotificationCampaignCategory
  audience: AudienceSpec
  channels: NotificationChannel[]
  title: string
  message: string
  memberLinkPath: string | null
  templateId: string | null
  eventDedupeKey: string | null
}

async function validateCampaignDraft(input: CampaignDraftInput): Promise<ValidatedCampaignDraft> {
  const eventType = input.eventType ?? NotificationEventType.ADMIN_BROADCAST
  if (
    eventType !== NotificationEventType.ADMIN_BROADCAST &&
    eventType !== NotificationEventType.POLICY_UPDATE
  ) {
    throw new AppError('EVENT_NOT_SUPPORTED', 'This notification type cannot be sent as a campaign.', {
      statusCode: 400,
    })
  }

  let audience: AudienceSpec
  try {
    audience = normalizeAudienceSpec(input.audience)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Choose a valid audience filter.'
    throw new AppError('VALIDATION_ERROR', msg, {
      statusCode: 400,
      fieldErrors: { audience: [msg] },
    })
  }

  let channels: NotificationChannel[]
  try {
    channels = normalizeCampaignChannels(input.channels)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Choose at least one channel.'
    throw new AppError('VALIDATION_ERROR', msg, {
      statusCode: 400,
      fieldErrors: { channels: [msg] },
    })
  }

  const title = input.title.trim()
  if (title.length < CAMPAIGN_LIMITS.titleMin || title.length > CAMPAIGN_LIMITS.titleMax) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Title must be ${CAMPAIGN_LIMITS.titleMin}–${CAMPAIGN_LIMITS.titleMax} characters.`,
      {
        statusCode: 400,
        fieldErrors: { title: [`Enter a title of ${CAMPAIGN_LIMITS.titleMin}–${CAMPAIGN_LIMITS.titleMax} characters.`] },
      },
    )
  }

  const message = input.message.trim()
  if (message.length < CAMPAIGN_LIMITS.messageMin || message.length > CAMPAIGN_LIMITS.messageMax) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Message must be ${CAMPAIGN_LIMITS.messageMin}–${CAMPAIGN_LIMITS.messageMax} characters.`,
      {
        statusCode: 400,
        fieldErrors: {
          message: [`Enter a message of ${CAMPAIGN_LIMITS.messageMin}–${CAMPAIGN_LIMITS.messageMax} characters.`],
        },
      },
    )
  }

  const memberLinkPath = input.memberLinkPath === undefined ? null : input.memberLinkPath
  if (!isAllowedMemberLinkPath(memberLinkPath)) {
    throw new AppError('VALIDATION_ERROR', 'Choose a supported in-app link destination.', {
      statusCode: 400,
      fieldErrors: { memberLinkPath: ['Choose a supported destination or leave blank.'] },
    })
  }

  let eventDedupeKey: string | null = null
  try {
    eventDedupeKey = normalizeEventDedupeKey(input.eventDedupeKey)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Invalid event key.'
    throw new AppError('VALIDATION_ERROR', msg, {
      statusCode: 400,
      fieldErrors: { eventDedupeKey: [msg] },
    })
  }

  const templateId = input.templateId || null
  if (templateId) {
    await assertCampaignTemplateCompatible(prisma, eventType, templateId)
  }

  return {
    eventType,
    category: input.category ?? NotificationCampaignCategory.ANNOUNCEMENT,
    audience,
    channels,
    title,
    message,
    memberLinkPath,
    templateId,
    eventDedupeKey,
  }
}

function buildPreviewLinkPath(memberLinkPath: string | null, sampleRecipientId: string): string | null {
  if (memberLinkPath === null) return null
  const sub = memberLinkPath.replace(/^\/+/, '')
  return `/dashboard/${encodeURIComponent(sampleRecipientId)}${sub ? `/${sub}` : ''}`
}

export interface CampaignPreviewResult {
  recipientCount: number
  excludedCount: number
  sampleRecipients: AudienceRecipient[]
  requiresConfirmation: boolean
  emailPreview: { subject: string; html: string; templateName: string } | null
  inAppPreview: { title: string; message: string; linkPath: string | null } | null
}

/**
 * Expands the audience and renders a live sample preview without writing anything to the database.
 */
export async function previewCampaign(
  input: CampaignDraftInput,
  options: { asOf?: string } = {},
): Promise<CampaignPreviewResult> {
  const draft = await validateCampaignDraft(input)
  const expansion = await expandAudienceRecipients(prisma, draft.audience, { asOf: options.asOf })
  const sampleRecipients = expansion.recipients.slice(0, PREVIEW_SAMPLE_SIZE)
  const first = sampleRecipients[0]
  const sampleName = first?.name ?? 'Adaeze Okafor'
  const sampleLinkPath = buildPreviewLinkPath(draft.memberLinkPath, first?.id ?? 'member-id')

  let emailPreview: CampaignPreviewResult['emailPreview'] = null
  if (draft.channels.includes(NotificationChannel.EMAIL)) {
    const resolved = await resolveTemplateForNotification(prisma, draft.eventType, draft.templateId)
    const templateRow = resolved.templateId
      ? await prisma.notificationTemplate.findUnique({
          where: { id: resolved.templateId },
          select: { name: true },
        })
      : null
    const appUrl = getAppBaseUrl()
    const entry = getCatalogueEntry(draft.eventType)
    const rendered = renderResolvedTemplate(resolved, {
      recipientName: sampleName,
      title: draft.title,
      message: draft.message,
      actionUrl: sampleLinkPath ? `${appUrl}${sampleLinkPath}` : '',
      eventLabel: entry.label,
      inAppNotice: draft.channels.includes(NotificationChannel.IN_APP) ? IN_APP_NOTICE : '',
      appUrl,
    })
    emailPreview = {
      subject: rendered.subject,
      html: rendered.html,
      templateName: templateRow?.name ?? 'Standard notification (default)',
    }
  }

  const inAppPreview = draft.channels.includes(NotificationChannel.IN_APP)
    ? {
        title: draft.title,
        message: draft.message,
        linkPath: sampleLinkPath,
      }
    : null

  return {
    recipientCount: expansion.recipients.length,
    excludedCount: expansion.excludedCount,
    sampleRecipients,
    requiresConfirmation: requiresLargeSendConfirmation(draft.audience.type, expansion.recipients.length),
    emailPreview,
    inAppPreview,
  }
}

/**
 * Sends a single preview email of the draft to the acting admin's own email address (audited).
 */
export async function sendCampaignTest(params: {
  actor: StaffActor
  title: string
  message: string
  memberLinkPath?: string | null
  templateId?: string | null
  channels?: NotificationChannel[]
}) {
  const title = params.title.trim()
  const message = params.message.trim()
  if (title.length < CAMPAIGN_LIMITS.titleMin || title.length > CAMPAIGN_LIMITS.titleMax) {
    throw new AppError('VALIDATION_ERROR', `Title must be ${CAMPAIGN_LIMITS.titleMin}–${CAMPAIGN_LIMITS.titleMax} characters.`)
  }
  if (message.length < CAMPAIGN_LIMITS.messageMin || message.length > CAMPAIGN_LIMITS.messageMax) {
    throw new AppError('VALIDATION_ERROR', `Message must be ${CAMPAIGN_LIMITS.messageMin}–${CAMPAIGN_LIMITS.messageMax} characters.`)
  }
  const memberLinkPath = params.memberLinkPath === undefined ? null : params.memberLinkPath
  if (!isAllowedMemberLinkPath(memberLinkPath)) {
    throw new AppError('VALIDATION_ERROR', 'Choose a supported in-app link destination.')
  }
  const templateId = params.templateId || null
  if (templateId) {
    await assertCampaignTemplateCompatible(prisma, NotificationEventType.ADMIN_BROADCAST, templateId)
  }

  const me = await prisma.user.findUnique({
    where: { id: params.actor.id },
    select: { email: true, name: true },
  })
  if (!me?.email) throw new AppError('NO_EMAIL', 'Your account has no email address.')

  const resolved = await resolveTemplateForNotification(prisma, NotificationEventType.ADMIN_BROADCAST, templateId)
  const appUrl = getAppBaseUrl()
  const sampleLink = buildPreviewLinkPath(memberLinkPath, 'sample-member')
  const alsoInApp = (params.channels ?? [NotificationChannel.IN_APP, NotificationChannel.EMAIL]).includes(
    NotificationChannel.IN_APP,
  )
  const rendered = renderResolvedTemplate(resolved, {
    recipientName: me.name,
    title,
    message,
    actionUrl: sampleLink ? `${appUrl}${sampleLink}` : '',
    eventLabel: getCatalogueEntry(NotificationEventType.ADMIN_BROADCAST).label,
    inAppNotice: alsoInApp ? IN_APP_NOTICE : '',
    appUrl,
  })

  const res = await sendEmail({
    to: me.email,
    subject: `[Test] ${rendered.subject}`,
    html: rendered.html,
    recipientId: params.actor.id,
    type: NotificationEventType.CUSTOM,
    templateId: rendered.templateId ?? undefined,
    templateVersionId: rendered.templateVersionId ?? undefined,
    triggeredBy: params.actor.id,
  })

  await recordAuditEvent({
    actorId: params.actor.id,
    actorRole: params.actor.role,
    action: AuditAction.NOTIFICATION_CAMPAIGN_TEST_SENT,
    entityType: 'NotificationCampaign',
    entityId: null,
    metadata: { templateId: rendered.templateId, delivered: res.success },
  })

  return res
}

function assertConfirmation(params: {
  audienceType: NotificationAudienceType
  recipientCount: number
  confirmed?: boolean
  expectedRecipientCount?: number
}) {
  if (params.recipientCount === 0) {
    throw new AppError('EMPTY_AUDIENCE', 'No active members match this audience filter.', { statusCode: 400 })
  }
  const needsConfirm = requiresLargeSendConfirmation(params.audienceType, params.recipientCount)
  if (needsConfirm && !params.confirmed) {
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      `Please preview and explicitly confirm before sending to ${params.recipientCount} member${params.recipientCount === 1 ? '' : 's'}.`,
      { statusCode: 400 },
    )
  }
  if (
    params.expectedRecipientCount !== undefined &&
    params.expectedRecipientCount !== params.recipientCount
  ) {
    throw new AppError(
      'AUDIENCE_CHANGED',
      `The matching audience changed from ${params.expectedRecipientCount} to ${params.recipientCount} member${params.recipientCount === 1 ? '' : 's'}. Preview again before confirming.`,
      { statusCode: 409 },
    )
  }
  return needsConfirm && Boolean(params.confirmed)
}

interface EnqueueCampaignResult {
  inAppIds: string[]
  emailIds: string[]
}

/**
 * Creates per-recipient `Notification` rows in bounded batches using the campaign's deduplication key.
 * Each recipient gets their own independent row(s) — one failure never hides or blocks another.
 */
async function enqueueCampaignRecipients(
  campaign: {
    id: string
    eventType: NotificationEventType
    channels: NotificationChannel[]
    title: string
    message: string
    memberLinkPath: string | null
    templateId: string | null
    eventDedupeKey: string | null
    createdById: string
  },
  recipients: readonly AudienceRecipient[],
  options: { deferEmailDispatch?: boolean } = {},
): Promise<EnqueueCampaignResult> {
  const dedupeKey = campaignDedupeKey(campaign.id, campaign.eventDedupeKey)
  const link = campaign.memberLinkPath !== null ? { member: campaign.memberLinkPath } : undefined
  const defer = options.deferEmailDispatch ?? recipients.length > INLINE_DISPATCH_MAX_RECIPIENTS
  const inAppIds: string[] = []
  const emailIds: string[] = []

  for (const batch of chunkArray(recipients, CAMPAIGN_BATCH_SIZE)) {
    const res = await enqueueNotifications(prisma, {
      event: campaign.eventType,
      recipientIds: batch.map((r) => r.id),
      title: campaign.title,
      message: campaign.message,
      link,
      channels: campaign.channels,
      dedupeKey,
      triggeredBy: campaign.createdById,
      templateId: campaign.templateId,
      campaignId: campaign.id,
      deferEmailDispatch: defer,
    })
    inAppIds.push(...res.inAppIds)
    emailIds.push(...res.emailIds)
  }

  return { inAppIds, emailIds }
}

export interface SendCampaignNowResult {
  campaignId: string
  recipientCount: number
  enqueuedInAppCount: number
  enqueuedEmailCount: number
  inAppIds: string[]
  emailIds: string[]
}

/**
 * Immediate send ("Send now"): expands audience, enforces explicit confirmation for large/broad
 * audiences, creates the campaign record, enqueues per-recipient rows in batches, and audits the send.
 */
export async function sendCampaignNow(params: {
  actor: StaffActor
  draft: CampaignDraftInput
  confirmed?: boolean
  expectedRecipientCount?: number
  asOf?: string
  deferEmailDispatch?: boolean
}): Promise<SendCampaignNowResult> {
  const draft = await validateCampaignDraft(params.draft)
  const expansion = await expandAudienceRecipients(prisma, draft.audience, { asOf: params.asOf })
  const confirmedLargeSend = assertConfirmation({
    audienceType: draft.audience.type,
    recipientCount: expansion.recipients.length,
    confirmed: params.confirmed,
    expectedRecipientCount: params.expectedRecipientCount,
  })

  const campaign = await prisma.notificationCampaign.create({
    data: {
      eventType: draft.eventType,
      category: draft.category,
      status: NotificationCampaignStatus.DISPATCHING,
      audienceType: draft.audience.type,
      audienceParams: serializeAudienceParams(draft.audience) as Prisma.InputJsonValue,
      channels: draft.channels,
      title: draft.title,
      message: draft.message,
      memberLinkPath: draft.memberLinkPath,
      templateId: draft.templateId,
      eventDedupeKey: draft.eventDedupeKey,
      recipientCount: expansion.recipients.length,
      createdById: params.actor.id,
      confirmedLargeSend,
    },
  })

  try {
    const enqueued = await enqueueCampaignRecipients(campaign, expansion.recipients, {
      deferEmailDispatch: params.deferEmailDispatch,
    })
    const dispatchedAt = new Date()

    await prisma.$transaction(async (tx) => {
      await tx.notificationCampaign.update({
        where: { id: campaign.id },
        data: {
          status: NotificationCampaignStatus.SENT,
          dispatchedAt,
          recipientCount: expansion.recipients.length,
          enqueuedInAppCount: enqueued.inAppIds.length,
          enqueuedEmailCount: enqueued.emailIds.length,
          errorMsg: null,
        },
      })
      await recordAuditEvent(
        {
          actorId: params.actor.id,
          actorRole: params.actor.role,
          action: AuditAction.NOTIFICATION_CAMPAIGN_SENT,
          entityType: 'NotificationCampaign',
          entityId: campaign.id,
          metadata: {
            eventType: draft.eventType,
            category: draft.category,
            audienceType: draft.audience.type,
            channels: draft.channels,
            recipientCount: expansion.recipients.length,
            enqueuedInAppCount: enqueued.inAppIds.length,
            enqueuedEmailCount: enqueued.emailIds.length,
            confirmedLargeSend,
            eventDedupeKey: draft.eventDedupeKey,
          },
        },
        tx,
      )
    })

    return {
      campaignId: campaign.id,
      recipientCount: expansion.recipients.length,
      enqueuedInAppCount: enqueued.inAppIds.length,
      enqueuedEmailCount: enqueued.emailIds.length,
      inAppIds: enqueued.inAppIds,
      emailIds: enqueued.emailIds,
    }
  } catch (error) {
    const summary = safeErrorSummary(error)
    await prisma.notificationCampaign
      .update({
        where: { id: campaign.id },
        data: { status: NotificationCampaignStatus.FAILED, errorMsg: summary },
      })
      .catch(() => undefined)
    await recordAuditEvent({
      actorId: params.actor.id,
      actorRole: params.actor.role,
      action: AuditAction.NOTIFICATION_CAMPAIGN_FAILED,
      entityType: 'NotificationCampaign',
      entityId: campaign.id,
      outcome: 'FAILURE',
      metadata: { error: summary },
    }).catch(() => undefined)
    throw error
  }
}

/**
 * Reusable bulk-notification entry point for later steps (notably P4-07 `POLICY_UPDATE` notices).
 * Sends one email and one in-app notification per active member through the P4-05 campaign pipeline
 * (batching, per-recipient records, deduplication by `eventDedupeKey`, no staff recipients).
 */
export async function sendBulkMemberNotification(params: {
  actor: StaffActor
  eventType: NotificationEventType
  title: string
  message: string
  eventDedupeKey: string
  memberLinkPath?: string | null
  templateId?: string | null
  channels?: NotificationChannel[]
  audience?: AudienceSpec
  expectedRecipientCount?: number
  deferEmailDispatch?: boolean
}): Promise<SendCampaignNowResult> {
  return sendCampaignNow({
    actor: params.actor,
    draft: {
      eventType: params.eventType,
      category: NotificationCampaignCategory.ESSENTIAL,
      audience: params.audience ?? { type: NotificationAudienceType.ALL_ACTIVE_MEMBERS },
      channels: params.channels ?? [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: params.title,
      message: params.message,
      memberLinkPath: params.memberLinkPath ?? '',
      templateId: params.templateId ?? null,
      eventDedupeKey: params.eventDedupeKey,
    },
    confirmed: true,
    expectedRecipientCount: params.expectedRecipientCount,
    deferEmailDispatch: params.deferEmailDispatch,
  })
}

export interface ScheduleCampaignResult {
  campaignId: string
  scheduledFor: Date
  estimatedRecipientCount: number
}

/**
 * Scheduled campaign ("Schedule for later"): stores the campaign in `SCHEDULED` without creating
 * any `Notification` rows yet. `runScheduledCampaignsJob` dispatches it once `scheduledFor` arrives.
 */
export async function scheduleCampaign(params: {
  actor: StaffActor
  draft: CampaignDraftInput
  scheduledFor: Date
  confirmed?: boolean
  expectedRecipientCount?: number
  now?: Date
  asOf?: string
}): Promise<ScheduleCampaignResult> {
  const now = params.now ?? new Date()
  const timeCheck = validateScheduleTime(params.scheduledFor, now)
  if (!timeCheck.ok) {
    throw new AppError('VALIDATION_ERROR', timeCheck.error, {
      statusCode: 400,
      fieldErrors: { scheduledFor: [timeCheck.error] },
    })
  }

  const draft = await validateCampaignDraft(params.draft)
  const expansion = await expandAudienceRecipients(prisma, draft.audience, { asOf: params.asOf })
  const confirmedLargeSend = assertConfirmation({
    audienceType: draft.audience.type,
    recipientCount: expansion.recipients.length,
    confirmed: params.confirmed,
    expectedRecipientCount: params.expectedRecipientCount,
  })

  const campaign = await prisma.$transaction(async (tx) => {
    const created = await tx.notificationCampaign.create({
      data: {
        eventType: draft.eventType,
        category: draft.category,
        status: NotificationCampaignStatus.SCHEDULED,
        audienceType: draft.audience.type,
        audienceParams: serializeAudienceParams(draft.audience) as Prisma.InputJsonValue,
        channels: draft.channels,
        title: draft.title,
        message: draft.message,
        memberLinkPath: draft.memberLinkPath,
        templateId: draft.templateId,
        eventDedupeKey: draft.eventDedupeKey,
        scheduledFor: params.scheduledFor,
        recipientCount: expansion.recipients.length,
        createdById: params.actor.id,
        confirmedLargeSend,
      },
    })
    await recordAuditEvent(
      {
        actorId: params.actor.id,
        actorRole: params.actor.role,
        action: AuditAction.NOTIFICATION_CAMPAIGN_SCHEDULED,
        entityType: 'NotificationCampaign',
        entityId: created.id,
        metadata: {
          eventType: draft.eventType,
          category: draft.category,
          audienceType: draft.audience.type,
          channels: draft.channels,
          estimatedRecipientCount: expansion.recipients.length,
          scheduledFor: params.scheduledFor.toISOString(),
          confirmedLargeSend,
          eventDedupeKey: draft.eventDedupeKey,
        },
      },
      tx,
    )
    return created
  })

  return {
    campaignId: campaign.id,
    scheduledFor: params.scheduledFor,
    estimatedRecipientCount: expansion.recipients.length,
  }
}

/**
 * Atomically cancels an unsent `SCHEDULED` campaign. Refuses if already dispatching, sent or cancelled.
 */
export async function cancelScheduledCampaign(params: {
  actor: StaffActor
  campaignId: string
  reason?: string | null
}): Promise<{ campaignId: string; cancelledAt: Date }> {
  const reason = (params.reason ?? '').trim() || null
  if (reason && reason.length > CAMPAIGN_LIMITS.cancellationReasonMax) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Reason must be at most ${CAMPAIGN_LIMITS.cancellationReasonMax} characters.`,
      { statusCode: 400 },
    )
  }

  const cancelledAt = new Date()

  await prisma.$transaction(async (tx) => {
    const existing = await tx.notificationCampaign.findUnique({
      where: { id: params.campaignId },
      select: { id: true, status: true, scheduledFor: true },
    })
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Notification campaign not found.', { statusCode: 404 })
    }
    const res = await tx.notificationCampaign.updateMany({
      where: { id: params.campaignId, status: NotificationCampaignStatus.SCHEDULED },
      data: {
        status: NotificationCampaignStatus.CANCELLED,
        cancelledById: params.actor.id,
        cancelledAt,
        cancellationReason: reason,
      },
    })
    if (res.count !== 1) {
      throw new AppError(
        'CANNOT_CANCEL_CAMPAIGN',
        'Only unsent scheduled notifications can be cancelled.',
        { statusCode: 409 },
      )
    }
    await recordAuditEvent(
      {
        actorId: params.actor.id,
        actorRole: params.actor.role,
        action: AuditAction.NOTIFICATION_CAMPAIGN_CANCELLED,
        entityType: 'NotificationCampaign',
        entityId: params.campaignId,
        metadata: {
          scheduledFor: existing.scheduledFor?.toISOString() ?? null,
          hasReason: Boolean(reason),
        },
      },
      tx,
    )
  })

  return { campaignId: params.campaignId, cancelledAt }
}

/** Minutes a campaign may sit in DISPATCHING before the job treats the attempt as interrupted and resumes it. */
export const STALE_DISPATCH_MINUTES = 30

async function countCampaignRows(campaignId: string): Promise<{ inApp: number; email: number }> {
  const grouped = await prisma.notification.groupBy({
    by: ['channel'],
    where: { campaignId },
    _count: { _all: true },
  })
  const of = (channel: NotificationChannel) => grouped.find((g) => g.channel === channel)?._count._all ?? 0
  return { inApp: of(NotificationChannel.IN_APP), email: of(NotificationChannel.EMAIL) }
}

export interface DispatchDueCampaignsSummary extends JobBatchResult {
  dispatched: number
  failed: number
  notificationsEnqueued: number
}

/**
 * Claims and dispatches `SCHEDULED` campaigns whose `scheduledFor <= now`, and resumes campaigns
 * (scheduled or send-now) stuck in `DISPATCHING` for more than `STALE_DISPATCH_MINUTES`.
 * Idempotent & concurrency-safe: each campaign is atomically claimed (`SCHEDULED` → `DISPATCHING`)
 * and per-recipient rows use the campaign deduplication key.
 */
export async function dispatchDueCampaigns(
  options: JobBatchOptions & { now?: Date } = {},
): Promise<DispatchDueCampaignsSummary> {
  const now = options.now ?? new Date()
  const asOf = toLagosDateString(now)
  const limit = options.limit ?? 25

  const due = await prisma.notificationCampaign.findMany({
    where: {
      status: NotificationCampaignStatus.SCHEDULED,
      scheduledFor: { lte: now },
      ...idAfter(options.afterId ?? undefined),
    },
    orderBy: { id: 'asc' },
    take: limit,
  })

  // A campaign left in DISPATCHING (request/job timed out or crashed mid-send) is resumed once it has
  // been untouched for STALE_DISPATCH_MINUTES. Safe because per-recipient rows are deduplicated.
  const stale = options.afterId
    ? []
    : await prisma.notificationCampaign.findMany({
        where: {
          status: NotificationCampaignStatus.DISPATCHING,
          updatedAt: { lt: new Date(now.getTime() - STALE_DISPATCH_MINUTES * 60_000) },
        },
        orderBy: { id: 'asc' },
        take: limit,
      })

  let dispatched = 0
  let failed = 0
  let notificationsEnqueued = 0
  let lastId: string | null = null

  const work = [
    ...stale.map((campaign) => ({ campaign, resumed: true })),
    ...due.map((campaign) => ({ campaign, resumed: false })),
  ]

  for (const { campaign, resumed } of work) {
    if (!resumed) lastId = campaign.id
    // Atomic claim: prevents double-dispatch across overlapping cron triggers or simultaneous cancellation.
    // Resuming re-claims on the observed `updatedAt` (bumped by the claim itself).
    const claimed = await prisma.notificationCampaign.updateMany({
      where: resumed
        ? { id: campaign.id, status: NotificationCampaignStatus.DISPATCHING, updatedAt: campaign.updatedAt }
        : { id: campaign.id, status: NotificationCampaignStatus.SCHEDULED, scheduledFor: { lte: now } },
      data: { status: NotificationCampaignStatus.DISPATCHING, updatedAt: new Date() },
    })
    if (claimed.count !== 1) continue

    try {
      const spec = deserializeAudienceSpec(campaign.audienceType, campaign.audienceParams)
      const expansion = await expandAudienceRecipients(prisma, spec, { asOf })
      const enqueued = await enqueueCampaignRecipients(campaign, expansion.recipients, {
        deferEmailDispatch: true,
      })
      // Count from the table: a resumed campaign already has rows from the interrupted attempt.
      const totals = await countCampaignRows(campaign.id)

      await prisma.$transaction(async (tx) => {
        await tx.notificationCampaign.update({
          where: { id: campaign.id },
          data: {
            status: NotificationCampaignStatus.SENT,
            dispatchedAt: now,
            recipientCount: expansion.recipients.length,
            enqueuedInAppCount: totals.inApp,
            enqueuedEmailCount: totals.email,
            errorMsg: null,
          },
        })
        await recordAuditEvent(
          {
            actorId: campaign.createdById,
            action: AuditAction.NOTIFICATION_CAMPAIGN_DISPATCHED,
            entityType: 'NotificationCampaign',
            entityId: campaign.id,
            metadata: {
              triggeredByJob: true,
              resumedStaleDispatch: resumed,
              scheduledFor: campaign.scheduledFor?.toISOString() ?? null,
              recipientCount: expansion.recipients.length,
              enqueuedInAppCount: totals.inApp,
              enqueuedEmailCount: totals.email,
            },
          },
          tx,
        )
      })

      dispatched++
      notificationsEnqueued += enqueued.inAppIds.length + enqueued.emailIds.length
    } catch (error) {
      failed++
      const summary = safeErrorSummary(error)
      await prisma.notificationCampaign
        .update({
          where: { id: campaign.id },
          data: { status: NotificationCampaignStatus.FAILED, errorMsg: summary },
        })
        .catch(() => undefined)
      await recordAuditEvent({
        actorId: campaign.createdById,
        action: AuditAction.NOTIFICATION_CAMPAIGN_FAILED,
        entityType: 'NotificationCampaign',
        entityId: campaign.id,
        outcome: 'FAILURE',
        metadata: { triggeredByJob: true, error: summary },
      }).catch(() => undefined)
    }
  }

  return {
    dispatched,
    failed,
    notificationsEnqueued,
    nextCursor: due.length >= limit ? lastId : null,
  }
}

/** Retries a single failed email notification row belonging to a campaign. */
export async function retryCampaignEmail(params: {
  actor: StaffActor
  campaignId: string
  notificationId: string
}) {
  const row = await prisma.notification.findFirst({
    where: {
      id: params.notificationId,
      campaignId: params.campaignId,
      channel: NotificationChannel.EMAIL,
    },
    select: { id: true, status: true, retryable: true },
  })
  if (!row) {
    throw new AppError('NOT_FOUND', 'Email notification row not found for this campaign.', { statusCode: 404 })
  }
  if (row.status !== NotificationStatus.FAILED) {
    throw new AppError('NOT_RETRYABLE', 'Only failed email deliveries can be retried.', { statusCode: 400 })
  }
  return retryNotification(row.id)
}

// ---------------------------------------------------------------------------------------------
// Read / admin query helpers
// ---------------------------------------------------------------------------------------------

export interface CampaignDeliveryBreakdown {
  inAppDelivered: number
  inAppRead: number
  emailPending: number
  emailSent: number
  emailDelivered: number
  emailFailed: number
}

export interface CampaignListItem {
  id: string
  eventType: NotificationEventType
  category: NotificationCampaignCategory
  status: NotificationCampaignStatus
  audienceType: NotificationAudienceType
  channels: NotificationChannel[]
  title: string
  scheduledFor: string | null
  dispatchedAt: string | null
  cancelledAt: string | null
  recipientCount: number
  enqueuedInAppCount: number
  enqueuedEmailCount: number
  confirmedLargeSend: boolean
  createdByName: string
  cancelledByName: string | null
  createdAt: string
  delivery: CampaignDeliveryBreakdown
}

async function loadDeliveryBreakdowns(campaignIds: string[]): Promise<Map<string, CampaignDeliveryBreakdown>> {
  const map = new Map<string, CampaignDeliveryBreakdown>()
  for (const id of campaignIds) {
    map.set(id, {
      inAppDelivered: 0,
      inAppRead: 0,
      emailPending: 0,
      emailSent: 0,
      emailDelivered: 0,
      emailFailed: 0,
    })
  }
  if (campaignIds.length === 0) return map

  const [grouped, readCounts] = await Promise.all([
    prisma.notification.groupBy({
      by: ['campaignId', 'channel', 'status'],
      where: { campaignId: { in: campaignIds } },
      _count: { _all: true },
    }),
    prisma.notification.groupBy({
      by: ['campaignId'],
      where: {
        campaignId: { in: campaignIds },
        channel: NotificationChannel.IN_APP,
        readAt: { not: null },
      },
      _count: { _all: true },
    }),
  ])

  for (const g of grouped) {
    if (!g.campaignId) continue
    const b = map.get(g.campaignId)
    if (!b) continue
    if (g.channel === NotificationChannel.IN_APP) {
      b.inAppDelivered += g._count._all
    } else if (g.channel === NotificationChannel.EMAIL) {
      if (g.status === NotificationStatus.PENDING) b.emailPending += g._count._all
      else if (g.status === NotificationStatus.SENT) b.emailSent += g._count._all
      else if (g.status === NotificationStatus.DELIVERED) b.emailDelivered += g._count._all
      else if (g.status === NotificationStatus.FAILED) b.emailFailed += g._count._all
    }
  }
  for (const r of readCounts) {
    if (!r.campaignId) continue
    const b = map.get(r.campaignId)
    if (b) b.inAppRead = r._count._all
  }
  return map
}

export async function listCampaigns(params: {
  status?: NotificationCampaignStatus | null
  page?: number
  pageSize?: number
} = {}): Promise<{ items: CampaignListItem[]; total: number; page: number; totalPages: number }> {
  const page = Math.max(1, params.page ?? 1)
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 20))
  const where: Prisma.NotificationCampaignWhereInput = params.status ? { status: params.status } : {}

  const [rows, total] = await Promise.all([
    prisma.notificationCampaign.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        createdBy: { select: { name: true } },
        cancelledBy: { select: { name: true } },
      },
    }),
    prisma.notificationCampaign.count({ where }),
  ])

  const breakdowns = await loadDeliveryBreakdowns(rows.map((r) => r.id))

  return {
    items: rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      category: r.category,
      status: r.status,
      audienceType: r.audienceType,
      channels: r.channels,
      title: r.title,
      scheduledFor: r.scheduledFor?.toISOString() ?? null,
      dispatchedAt: r.dispatchedAt?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      recipientCount: r.recipientCount,
      enqueuedInAppCount: r.enqueuedInAppCount,
      enqueuedEmailCount: r.enqueuedEmailCount,
      confirmedLargeSend: r.confirmedLargeSend,
      createdByName: r.createdBy.name,
      cancelledByName: r.cancelledBy?.name ?? null,
      createdAt: r.createdAt.toISOString(),
      delivery: breakdowns.get(r.id)!,
    })),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  }
}

export interface CampaignRecipientRow {
  id: string
  recipientId: string
  recipientName: string
  memberNumber: string | null
  channel: NotificationChannel
  status: NotificationStatus
  attemptCount: number
  retryable: boolean
  sentAt: string | null
  deliveredAt: string | null
  readAt: string | null
  failedAt: string | null
  errorMsg: string | null
}

export interface CampaignDetail extends CampaignListItem {
  message: string
  memberLinkPath: string | null
  eventDedupeKey: string | null
  cancellationReason: string | null
  errorMsg: string | null
  templateName: string | null
  recipients: CampaignRecipientRow[]
  recipientsTotal: number
  recipientsPage: number
  recipientsTotalPages: number
}

export async function getCampaignDetail(
  campaignId: string,
  options: {
    page?: number
    pageSize?: number
    channel?: NotificationChannel | null
    status?: NotificationStatus | null
  } = {},
): Promise<CampaignDetail | null> {
  const row = await prisma.notificationCampaign.findUnique({
    where: { id: campaignId },
    include: {
      createdBy: { select: { name: true } },
      cancelledBy: { select: { name: true } },
      template: { select: { name: true } },
    },
  })
  if (!row) return null

  const page = Math.max(1, options.page ?? 1)
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25))
  const notifWhere: Prisma.NotificationWhereInput = {
    campaignId: row.id,
    ...(options.channel ? { channel: options.channel } : {}),
    ...(options.status ? { status: options.status } : {}),
  }

  const [breakdowns, notifRows, notifTotal] = await Promise.all([
    loadDeliveryBreakdowns([row.id]),
    prisma.notification.findMany({
      where: notifWhere,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        recipientId: true,
        channel: true,
        status: true,
        attemptCount: true,
        retryable: true,
        sentAt: true,
        deliveredAt: true,
        readAt: true,
        failedAt: true,
        errorMsg: true,
        recipient: {
          select: {
            name: true,
            membership: { select: { membershipNumber: true } },
          },
        },
      },
    }),
    prisma.notification.count({ where: notifWhere }),
  ])

  return {
    id: row.id,
    eventType: row.eventType,
    category: row.category,
    status: row.status,
    audienceType: row.audienceType,
    channels: row.channels,
    title: row.title,
    message: row.message,
    memberLinkPath: row.memberLinkPath,
    eventDedupeKey: row.eventDedupeKey,
    scheduledFor: row.scheduledFor?.toISOString() ?? null,
    dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancellationReason: row.cancellationReason,
    errorMsg: row.errorMsg,
    recipientCount: row.recipientCount,
    enqueuedInAppCount: row.enqueuedInAppCount,
    enqueuedEmailCount: row.enqueuedEmailCount,
    confirmedLargeSend: row.confirmedLargeSend,
    createdByName: row.createdBy.name,
    cancelledByName: row.cancelledBy?.name ?? null,
    templateName: row.template?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    delivery: breakdowns.get(row.id)!,
    recipients: notifRows.map((n) => ({
      id: n.id,
      recipientId: n.recipientId,
      recipientName: n.recipient.name,
      memberNumber: n.recipient.membership?.membershipNumber ?? null,
      channel: n.channel,
      status: n.status,
      attemptCount: n.attemptCount,
      retryable: n.retryable,
      sentAt: n.sentAt?.toISOString() ?? null,
      deliveredAt: n.deliveredAt?.toISOString() ?? null,
      readAt: n.readAt?.toISOString() ?? null,
      failedAt: n.failedAt?.toISOString() ?? null,
      errorMsg: n.errorMsg,
    })),
    recipientsTotal: notifTotal,
    recipientsPage: page,
    recipientsTotalPages: Math.max(1, Math.ceil(notifTotal / pageSize)),
  }
}

/** Active member picker for SPECIFIC_MEMBERS (never returns staff or inactive accounts). */
export async function searchActiveMembersForPicker(query: string): Promise<AudienceRecipient[]> {
  const q = query.trim()
  const rows = await prisma.user.findMany({
    where: {
      role: UserRole.USER,
      isActive: true,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { membership: { membershipNumber: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    select: { id: true, name: true, membership: { select: { membershipNumber: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 25,
  })
  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    memberNumber: u.membership?.membershipNumber ?? null,
  }))
}

/** Active e-ajo groups for the optional ACTIVE_EAJO_PARTICIPANTS group selector. */
export async function listActiveEAjoGroupsForPicker(): Promise<
  Array<{ id: string; title: string; activeParticipantCount: number }>
> {
  const groups = await prisma.eAjoGroup.findMany({
    where: { status: EAjoStatus.ACTIVE },
    orderBy: { title: 'asc' },
    select: {
      id: true,
      title: true,
      _count: { select: { members: { where: { status: EAjoMemberStatus.ACTIVE, user: { role: UserRole.USER, isActive: true } } } } },
    },
  })
  return groups.map((g) => ({
    id: g.id,
    title: g.title,
    activeParticipantCount: g._count.members,
  }))
}

/** Templates eligible for ADMIN_BROADCAST (general templates or templates scoped to ADMIN_BROADCAST). */
export async function listBroadcastTemplates(): Promise<Array<{ id: string; name: string; isSystem: boolean }>> {
  const rows = await prisma.notificationTemplate.findMany({
    where: {
      archivedAt: null,
      currentVersion: { gt: 0 },
      OR: [
        { eventType: null, systemKey: null },
        { systemKey: 'standard' },
        { eventType: NotificationEventType.ADMIN_BROADCAST },
      ],
    },
    orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    select: { id: true, name: true, isSystem: true },
  })
  return rows
}
