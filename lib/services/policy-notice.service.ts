/**
 * Policy-update drafts and member announcement service (P4-07, D-09).
 *
 * Server-only (no 'use server'): server actions in `models/notifications/policy-notices.ts`
 * enforce `POLICY_NOTICES_MANAGE` before calling these functions.
 *
 * Key guarantees:
 * - Multiple rate/penalty edits made before sending accumulate into a single open `DRAFT`
 *   (serialized with a PostgreSQL transaction advisory lock).
 * - Nothing is EVER sent automatically when a rate changes.
 * - Sending requires an explicit admin action (`POLICY_NOTICES_MANAGE`), explicit confirmation,
 *   and dispatches through the P4-05 bulk pipeline (`sendBulkMemberNotification`) with
 *   `eventType: POLICY_UPDATE` and `eventDedupeKey: policy-update:<draftId>` — one email and one
 *   in-app notification per active member, batched, retriable per recipient, and never sent to staff.
 * - Existing loans and savings plans keep their snapshotted terms regardless of announcements.
 */
import type { Prisma } from '@/generated/prisma/client'
import {
  NotificationAudienceType,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  PolicyUpdateStatus,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import type { StaffActor } from '@/lib/authz/guards'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import {
  appendChangeToCustomBodyText,
  DEFAULT_POLICY_NOTICE_TITLE,
  generateDraftBodyText,
  parsePolicyChanges,
  POLICY_NOTICE_LIMITS,
  renderSafeDraftHtml,
  resolveDraftBodyText,
  validatePolicyDraftInput,
  type PolicyChangeEntry,
} from '@/lib/domain/policy-notice'
import { getCatalogueEntry } from '@/features/notification/catalogue'
import { sendEmail } from '@/features/notification/channels/email.channel'
import {
  assertCampaignTemplateCompatible,
  ensureSystemTemplates,
  getAppBaseUrl,
  renderResolvedTemplate,
  resolveTemplateForNotification,
} from '@/features/notification/templates/template.service'
import { expandAudienceRecipients } from '@/features/notification/campaigns/audience'
import {
  getCampaignDetail,
  previewCampaign,
  retryCampaignEmail,
  sendBulkMemberNotification,
  type CampaignDetail,
  type CampaignPreviewResult,
} from '@/features/notification/campaigns/campaign.service'

type DbClient = Prisma.TransactionClient | typeof prisma

const IN_APP_NOTICE = 'You can also see this message under Notifications when you sign in.'
const POLICY_DRAFT_LOCK_KEY = 'policy_update_draft'

/**
 * Serialises every writer of policy-update drafts (rate-change appends, edits, regeneration,
 * discard and the send claim) so a rate change can never land on a draft that is being sent or
 * discarded, nor be silently dropped from the copy that goes out.
 */
async function lockPolicyDrafts(tx: DbClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${POLICY_DRAFT_LOCK_KEY}))`
}

export interface OpenPolicyDraftSummary {
  id: string
  title: string
  changesCount: number
  updatedAt: string
}

export interface PolicyUpdateDraftListItem {
  id: string
  status: PolicyUpdateStatus
  title: string
  changesCount: number
  changes: PolicyChangeEntry[]
  createdAt: string
  updatedAt: string
  sentAt: string | null
  sentByName: string | null
  recipientCount: number | null
  discardedAt: string | null
  discardedByName: string | null
  discardReason: string | null
  campaignId: string | null
}

export interface PolicyUpdateTemplateOption {
  id: string
  name: string
  isSystem: boolean
  systemKey: string | null
}

export interface PolicyUpdateDraftDetail extends PolicyUpdateDraftListItem {
  bodyText: string
  bodyHtml: string
  templateId: string | null
  templateName: string | null
  createdByName: string | null
  editedByName: string | null
  editedAt: string | null
  /** Live audience + email/in-app preview when status === DRAFT; null otherwise. */
  preview: CampaignPreviewResult | null
  /** Per-recipient delivery breakdown & log when status === SENT and linked to a campaign. */
  campaignDelivery: CampaignDetail | null
  /** Eligible templates (policy-update system template, standard, general, POLICY_UPDATE-scoped). */
  availableTemplates: PolicyUpdateTemplateOption[]
  /** Template currently resolved if no per-draft override is selected. */
  defaultTemplateName: string
  defaultTemplateId: string | null
}

export interface SendPolicyUpdateResult {
  draftId: string
  campaignId: string
  recipientCount: number
  enqueuedInAppCount: number
  enqueuedEmailCount: number
  sentAt: string
}

/**
 * Appends a rate/penalty change to the current open `PolicyUpdateDraft` (or creates one if none exists).
 * Never sends any notification automatically.
 */
export async function appendPolicyUpdateDraft(
  change: PolicyChangeEntry,
  tx: DbClient = prisma,
  actorId?: string | null,
): Promise<{ id: string; changesCount: number }> {
  // Serialize concurrent rate edits so multiple changes in one sitting land on one draft.
  await lockPolicyDrafts(tx)

  const existingDraft = await tx.policyUpdateDraft.findFirst({
    where: { status: PolicyUpdateStatus.DRAFT },
    orderBy: { createdAt: 'desc' },
  })

  const changesList: PolicyChangeEntry[] = existingDraft
    ? parsePolicyChanges(existingDraft.changes)
    : []
  changesList.push(change)

  let bodyText: string
  if (existingDraft && existingDraft.editedAt !== null && existingDraft.bodyText.trim().length > 0) {
    bodyText = appendChangeToCustomBodyText(existingDraft.bodyText, change)
  } else {
    bodyText = generateDraftBodyText(changesList)
  }
  const bodyHtml = renderSafeDraftHtml(bodyText)

  let draftId: string
  if (existingDraft) {
    const updated = await tx.policyUpdateDraft.update({
      where: { id: existingDraft.id },
      data: {
        title: existingDraft.editedAt ? existingDraft.title : DEFAULT_POLICY_NOTICE_TITLE,
        bodyText,
        bodyHtml,
        changes: changesList as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    })
    draftId = updated.id
  } else {
    const created = await tx.policyUpdateDraft.create({
      data: {
        status: PolicyUpdateStatus.DRAFT,
        title: DEFAULT_POLICY_NOTICE_TITLE,
        bodyText,
        bodyHtml,
        changes: changesList as unknown as Prisma.InputJsonValue,
        createdById: actorId ?? null,
      },
      select: { id: true },
    })
    draftId = created.id
  }

  await recordAuditEvent(
    {
      actorId: actorId ?? null,
      action: AuditAction.POLICY_NOTICE_DRAFTED,
      entityType: 'PolicyUpdateDraft',
      entityId: draftId,
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        changeKind: change.kind,
        productOrTerm: change.productOrTerm,
        effectiveFrom: change.effectiveFrom,
        changesCount: changesList.length,
        appendedToExisting: Boolean(existingDraft),
      },
    },
    tx as Prisma.TransactionClient,
  )

  return { id: draftId, changesCount: changesList.length }
}

/** Lightweight summary of the currently open unsent draft (for banners on rate settings pages). */
export async function getOpenPolicyUpdateDraftSummary(): Promise<OpenPolicyDraftSummary | null> {
  const openDraft = await prisma.policyUpdateDraft.findFirst({
    where: { status: PolicyUpdateStatus.DRAFT },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, title: true, changes: true, updatedAt: true },
  })
  if (!openDraft) return null
  const changesCount = parsePolicyChanges(openDraft.changes).length
  if (changesCount === 0) return null
  return {
    id: openDraft.id,
    title: openDraft.title,
    changesCount,
    updatedAt: openDraft.updatedAt.toISOString(),
  }
}

/** Templates compatible with `POLICY_UPDATE` notices (system policy-update, standard, general, or POLICY_UPDATE-scoped). */
export async function listPolicyUpdateTemplates(): Promise<PolicyUpdateTemplateOption[]> {
  await ensureSystemTemplates()
  const rows = await prisma.notificationTemplate.findMany({
    where: {
      archivedAt: null,
      currentVersion: { gt: 0 },
      OR: [
        { systemKey: 'policy-update' },
        { systemKey: 'standard' },
        { eventType: NotificationEventType.POLICY_UPDATE },
        { eventType: null, systemKey: null },
      ],
    },
    orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    select: { id: true, name: true, isSystem: true, systemKey: true },
  })
  return rows
}

/** Lists policy-update drafts and sent/discarded history (paginated). */
export async function listPolicyUpdateDrafts(
  options: { status?: PolicyUpdateStatus | null; page?: number; pageSize?: number } = {},
): Promise<{
  items: PolicyUpdateDraftListItem[]
  total: number
  page: number
  totalPages: number
  openDraft: OpenPolicyDraftSummary | null
}> {
  const page = Math.max(1, options.page ?? 1)
  const pageSize = Math.min(50, Math.max(1, options.pageSize ?? 20))
  const where: Prisma.PolicyUpdateDraftWhereInput = options.status ? { status: options.status } : {}

  const [rows, total, openDraft] = await Promise.all([
    prisma.policyUpdateDraft.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        sentBy: { select: { name: true } },
        discardedBy: { select: { name: true } },
      },
    }),
    prisma.policyUpdateDraft.count({ where }),
    getOpenPolicyUpdateDraftSummary(),
  ])

  const items: PolicyUpdateDraftListItem[] = rows.map((r) => {
    const changes = parsePolicyChanges(r.changes)
    return {
      id: r.id,
      status: r.status,
      title: r.title,
      changesCount: changes.length,
      changes,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      sentAt: r.sentAt?.toISOString() ?? null,
      sentByName: r.sentBy?.name ?? null,
      recipientCount: r.recipientCount,
      discardedAt: r.discardedAt?.toISOString() ?? null,
      discardedByName: r.discardedBy?.name ?? null,
      discardReason: r.discardReason,
      campaignId: r.campaignId,
    }
  })

  return {
    items,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    openDraft,
  }
}

/** Loads a single policy-update draft with live preview (for DRAFT) or delivery log (for SENT). */
export async function getPolicyUpdateDraftDetail(
  id: string,
  options: {
    deliveryPage?: number
    channel?: NotificationChannel | null
    deliveryStatus?: NotificationStatus | null
  } = {},
): Promise<PolicyUpdateDraftDetail | null> {
  const [row, availableTemplates] = await Promise.all([
    prisma.policyUpdateDraft.findUnique({
      where: { id },
      include: {
        createdBy: { select: { name: true } },
        editedBy: { select: { name: true } },
        sentBy: { select: { name: true } },
        discardedBy: { select: { name: true } },
        template: { select: { id: true, name: true } },
      },
    }),
    listPolicyUpdateTemplates(),
  ])
  if (!row) return null

  const changes = parsePolicyChanges(row.changes)
  const bodyText = resolveDraftBodyText(row)
  const resolvedDefault = await resolveTemplateForNotification(prisma, NotificationEventType.POLICY_UPDATE, null)
  const defaultTemplateRow = resolvedDefault.templateId
    ? await prisma.notificationTemplate.findUnique({
        where: { id: resolvedDefault.templateId },
        select: { id: true, name: true },
      })
    : null

  let preview: CampaignPreviewResult | null = null
  if (row.status === PolicyUpdateStatus.DRAFT) {
    preview = await previewCampaign({
      eventType: NotificationEventType.POLICY_UPDATE,
      audience: { type: NotificationAudienceType.ALL_ACTIVE_MEMBERS },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: row.title,
      message: bodyText,
      memberLinkPath: '',
      templateId: row.templateId,
    })
  }

  let campaignDelivery: CampaignDetail | null = null
  if (row.status === PolicyUpdateStatus.SENT && row.campaignId) {
    campaignDelivery = await getCampaignDetail(row.campaignId, {
      page: options.deliveryPage ?? 1,
      channel: options.channel ?? null,
      status: options.deliveryStatus ?? null,
    })
  }

  return {
    id: row.id,
    status: row.status,
    title: row.title,
    bodyText,
    bodyHtml: row.bodyHtml || renderSafeDraftHtml(bodyText),
    changesCount: changes.length,
    changes,
    templateId: row.templateId,
    templateName: row.template?.name ?? null,
    createdByName: row.createdBy?.name ?? null,
    editedByName: row.editedBy?.name ?? null,
    editedAt: row.editedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
    sentByName: row.sentBy?.name ?? null,
    recipientCount: row.recipientCount,
    discardedAt: row.discardedAt?.toISOString() ?? null,
    discardedByName: row.discardedBy?.name ?? null,
    discardReason: row.discardReason,
    campaignId: row.campaignId,
    preview,
    campaignDelivery,
    availableTemplates,
    defaultTemplateName: defaultTemplateRow?.name ?? 'Policy update announcement (default)',
    defaultTemplateId: defaultTemplateRow?.id ?? null,
  }
}

/** Updates an open draft's headline, body copy, and optional email template (never sends). */
export async function updatePolicyUpdateDraft(params: {
  actor: StaffActor
  draftId: string
  title: string
  bodyText: string
  templateId?: string | null
  expectedUpdatedAt?: string
}): Promise<{ id: string; title: string; bodyText: string; updatedAt: string }> {
  const checked = validatePolicyDraftInput({ title: params.title, bodyText: params.bodyText })
  if (!checked.ok) {
    throw new AppError('VALIDATION_ERROR', checked.error, {
      statusCode: 400,
      fieldErrors: { [checked.field]: [checked.error] },
    })
  }

  const templateId = params.templateId || null
  if (templateId) {
    await assertCampaignTemplateCompatible(prisma, NotificationEventType.POLICY_UPDATE, templateId)
  }

  const bodyHtml = renderSafeDraftHtml(checked.bodyText)
  const now = new Date()

  return prisma.$transaction(async (tx) => {
    await lockPolicyDrafts(tx)
    const existing = await tx.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
    }
    if (existing.status !== PolicyUpdateStatus.DRAFT) {
      throw new AppError('INVALID_STATE', 'Only open drafts can be edited.', { statusCode: 409 })
    }

    const where: Prisma.PolicyUpdateDraftWhereInput = {
      id: params.draftId,
      status: PolicyUpdateStatus.DRAFT,
      ...(params.expectedUpdatedAt ? { updatedAt: new Date(params.expectedUpdatedAt) } : {}),
    }

    const res = await tx.policyUpdateDraft.updateMany({
      where,
      data: {
        title: checked.title,
        bodyText: checked.bodyText,
        bodyHtml,
        templateId,
        editedById: params.actor.id,
        editedAt: now,
      },
    })
    if (res.count !== 1) {
      throw new AppError(
        'STALE_STATE',
        'This draft was updated by someone else or a new rate change. Reload and try again.',
        { statusCode: 409 },
      )
    }

    const reloaded = await tx.policyUpdateDraft.findUniqueOrThrow({
      where: { id: params.draftId },
      select: { id: true, title: true, bodyText: true, updatedAt: true },
    })

    await recordAuditEvent(
      {
        actorId: params.actor.id,
        actorRole: params.actor.role,
        action: AuditAction.POLICY_NOTICE_UPDATED,
        entityType: 'PolicyUpdateDraft',
        entityId: params.draftId,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          titleChanged: existing.title !== checked.title,
          bodyChanged: resolveDraftBodyText(existing) !== checked.bodyText,
          templateId,
        },
      },
      tx,
    )

    return {
      id: reloaded.id,
      title: reloaded.title,
      bodyText: reloaded.bodyText,
      updatedAt: reloaded.updatedAt.toISOString(),
    }
  })
}

/** Regenerates an open draft's copy cleanly from its recorded changes list. */
export async function regeneratePolicyUpdateDraftCopy(params: {
  actor: StaffActor
  draftId: string
}): Promise<{ id: string; title: string; bodyText: string; updatedAt: string }> {
  return prisma.$transaction(async (tx) => {
    await lockPolicyDrafts(tx)
    const existing = await tx.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
    }
    if (existing.status !== PolicyUpdateStatus.DRAFT) {
      throw new AppError('INVALID_STATE', 'Only open drafts can be regenerated.', { statusCode: 409 })
    }

    const changes = parsePolicyChanges(existing.changes)
    const bodyText = generateDraftBodyText(changes)
    const bodyHtml = renderSafeDraftHtml(bodyText)

    const res = await tx.policyUpdateDraft.updateMany({
      where: { id: params.draftId, status: PolicyUpdateStatus.DRAFT },
      data: {
        title: DEFAULT_POLICY_NOTICE_TITLE,
        bodyText,
        bodyHtml,
        editedById: params.actor.id,
        editedAt: null,
      },
    })
    if (res.count !== 1) {
      throw new AppError('STALE_STATE', 'This draft is no longer open.', { statusCode: 409 })
    }

    const reloaded = await tx.policyUpdateDraft.findUniqueOrThrow({
      where: { id: params.draftId },
      select: { id: true, title: true, bodyText: true, updatedAt: true },
    })

    await recordAuditEvent(
      {
        actorId: params.actor.id,
        actorRole: params.actor.role,
        action: AuditAction.POLICY_NOTICE_UPDATED,
        entityType: 'PolicyUpdateDraft',
        entityId: params.draftId,
        outcome: AuditOutcome.SUCCESS,
        metadata: { regeneratedFromChanges: true, changesCount: changes.length },
      },
      tx,
    )

    return {
      id: reloaded.id,
      title: reloaded.title,
      bodyText: reloaded.bodyText,
      updatedAt: reloaded.updatedAt.toISOString(),
    }
  })
}

/** Dry-run preview of a policy-update draft (active member count + rendered email & in-app preview). */
export async function previewPolicyUpdateDraft(params: {
  draftId: string
  title?: string
  bodyText?: string
  templateId?: string | null
}): Promise<CampaignPreviewResult> {
  await ensureSystemTemplates()
  const existing = await prisma.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
  if (!existing) {
    throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
  }
  const title = params.title ?? existing.title
  const bodyText = params.bodyText ?? resolveDraftBodyText(existing)
  const templateId = params.templateId === undefined ? existing.templateId : params.templateId

  return previewCampaign({
    eventType: NotificationEventType.POLICY_UPDATE,
    audience: { type: NotificationAudienceType.ALL_ACTIVE_MEMBERS },
    channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
    title,
    message: bodyText,
    memberLinkPath: '',
    templateId,
  })
}

/** Sends a single `[Test]` preview email of the draft ONLY to the signed-in admin's own address. */
export async function sendPolicyUpdateTestEmail(params: {
  actor: StaffActor
  draftId: string
  title?: string
  bodyText?: string
  templateId?: string | null
}) {
  await ensureSystemTemplates()
  const existing = await prisma.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
  if (!existing) {
    throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
  }

  const checked = validatePolicyDraftInput({
    title: params.title ?? existing.title,
    bodyText: params.bodyText ?? resolveDraftBodyText(existing),
  })
  if (!checked.ok) {
    throw new AppError('VALIDATION_ERROR', checked.error, {
      statusCode: 400,
      fieldErrors: { [checked.field]: [checked.error] },
    })
  }

  const templateId = (params.templateId === undefined ? existing.templateId : params.templateId) || null
  if (templateId) {
    await assertCampaignTemplateCompatible(prisma, NotificationEventType.POLICY_UPDATE, templateId)
  }

  const me = await prisma.user.findUnique({
    where: { id: params.actor.id },
    select: { email: true, name: true },
  })
  if (!me?.email) {
    throw new AppError('NO_EMAIL', 'Your account has no email address.', { statusCode: 400 })
  }

  const resolved = await resolveTemplateForNotification(prisma, NotificationEventType.POLICY_UPDATE, templateId)
  const appUrl = getAppBaseUrl()
  const rendered = renderResolvedTemplate(resolved, {
    recipientName: me.name,
    title: checked.title,
    message: checked.bodyText,
    actionUrl: `${appUrl}/dashboard/sample-member`,
    eventLabel: getCatalogueEntry(NotificationEventType.POLICY_UPDATE).label,
    inAppNotice: IN_APP_NOTICE,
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
    action: AuditAction.POLICY_NOTICE_TEST_SENT,
    entityType: 'PolicyUpdateDraft',
    entityId: params.draftId,
    outcome: res.success ? AuditOutcome.SUCCESS : AuditOutcome.FAILURE,
    metadata: { templateId: rendered.templateId, delivered: res.success },
  })

  return res
}

/** Discards an open draft without sending anything. Subsequent rate changes will start a fresh draft. */
export async function discardPolicyUpdateDraft(params: {
  actor: StaffActor
  draftId: string
  reason?: string | null
}): Promise<{ id: string; discardedAt: string }> {
  const reason = (params.reason ?? '').trim()
  if (reason.length > POLICY_NOTICE_LIMITS.discardReasonMax) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Reason must be at most ${POLICY_NOTICE_LIMITS.discardReasonMax} characters.`,
      {
        statusCode: 400,
        fieldErrors: { reason: [`Keep the reason under ${POLICY_NOTICE_LIMITS.discardReasonMax} characters.`] },
      },
    )
  }

  const now = new Date()

  return prisma.$transaction(async (tx) => {
    await lockPolicyDrafts(tx)
    const existing = await tx.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
    }
    if (existing.status !== PolicyUpdateStatus.DRAFT) {
      throw new AppError(
        'INVALID_STATE',
        existing.status === PolicyUpdateStatus.SENT
          ? 'This policy update has already been sent and cannot be discarded.'
          : 'This policy update draft has already been discarded.',
        { statusCode: 409 },
      )
    }

    const res = await tx.policyUpdateDraft.updateMany({
      where: { id: params.draftId, status: PolicyUpdateStatus.DRAFT },
      data: {
        status: PolicyUpdateStatus.DISCARDED,
        discardedAt: now,
        discardedById: params.actor.id,
        discardReason: reason || null,
      },
    })
    if (res.count !== 1) {
      throw new AppError('STALE_STATE', 'This draft was already sent or discarded.', { statusCode: 409 })
    }

    const changes = parsePolicyChanges(existing.changes)
    await recordAuditEvent(
      {
        actorId: params.actor.id,
        actorRole: params.actor.role,
        action: AuditAction.POLICY_NOTICE_DISCARDED,
        entityType: 'PolicyUpdateDraft',
        entityId: params.draftId,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          changesCount: changes.length,
          reason: reason || null,
        },
      },
      tx,
    )

    return { id: params.draftId, discardedAt: now.toISOString() }
  })
}

/**
 * Explicitly sends an open policy-update draft to every active member (email + in-app) through
 * the P4-05 bulk notification pipeline (`sendBulkMemberNotification`).
 *
 * - Requires `confirmed: true` (and checks `expectedRecipientCount` when supplied).
 * - Atomically transitions `DRAFT → SENT` before dispatching so concurrent clicks cannot double-send.
 * - Uses `eventDedupeKey: policy-update:<draftId>` for DB-level per-recipient deduplication.
 * - Staff accounts (`OWNER`/`ADMIN`) and inactive accounts are never recipients.
 */
export async function sendPolicyUpdateDraft(params: {
  actor: StaffActor
  draftId: string
  title?: string
  bodyText?: string
  templateId?: string | null
  confirmed: boolean
  expectedRecipientCount?: number
  /** `updatedAt` of the draft the admin reviewed; a later rate change or edit makes the send stale. */
  expectedUpdatedAt?: string
  deferEmailDispatch?: boolean
}): Promise<SendPolicyUpdateResult> {
  if (!params.confirmed) {
    throw new AppError(
      'CONFIRMATION_REQUIRED',
      'Please preview and explicitly confirm before sending this policy update to all active members.',
      { statusCode: 400 },
    )
  }

  await ensureSystemTemplates()

  const existing = await prisma.policyUpdateDraft.findUnique({ where: { id: params.draftId } })
  if (!existing) {
    throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
  }
  if (existing.status !== PolicyUpdateStatus.DRAFT) {
    throw new AppError(
      'INVALID_STATE',
      existing.status === PolicyUpdateStatus.SENT
        ? 'This policy update has already been sent.'
        : 'Discarded drafts cannot be sent.',
      { statusCode: 409 },
    )
  }

  const checked = validatePolicyDraftInput({
    title: params.title ?? existing.title,
    bodyText: params.bodyText ?? resolveDraftBodyText(existing),
  })
  if (!checked.ok) {
    throw new AppError('VALIDATION_ERROR', checked.error, {
      statusCode: 400,
      fieldErrors: { [checked.field]: [checked.error] },
    })
  }

  const templateId = (params.templateId === undefined ? existing.templateId : params.templateId) || null
  if (templateId) {
    await assertCampaignTemplateCompatible(prisma, NotificationEventType.POLICY_UPDATE, templateId)
  }

  // Verify non-empty active-member audience (and count match) before transitioning the draft.
  const expansion = await expandAudienceRecipients(prisma, {
    type: NotificationAudienceType.ALL_ACTIVE_MEMBERS,
  })
  if (expansion.recipients.length === 0) {
    throw new AppError('EMPTY_AUDIENCE', 'There are no active members to send this announcement to.', {
      statusCode: 400,
    })
  }
  if (
    params.expectedRecipientCount !== undefined &&
    params.expectedRecipientCount !== expansion.recipients.length
  ) {
    throw new AppError(
      'AUDIENCE_CHANGED',
      `The active member count changed from ${params.expectedRecipientCount} to ${expansion.recipients.length}. Refresh and confirm again.`,
      { statusCode: 409 },
    )
  }

  const sentAt = new Date()
  const bodyHtml = renderSafeDraftHtml(checked.bodyText)

  // Atomic conditional claim: only one caller can transition DRAFT → SENT, and only for the
  // version of the draft that was reviewed. A rate change appended (or an edit saved) after the
  // admin loaded the draft changes `updatedAt`, so the send is refused instead of announcing a
  // copy that leaves that change out while closing the draft that records it.
  const reviewedUpdatedAt = params.expectedUpdatedAt
    ? new Date(params.expectedUpdatedAt)
    : existing.updatedAt
  if (Number.isNaN(reviewedUpdatedAt.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Invalid draft version.', { statusCode: 400 })
  }
  const claimed = await prisma.$transaction(async (tx) => {
    await lockPolicyDrafts(tx)
    return tx.policyUpdateDraft.updateMany({
      where: { id: params.draftId, status: PolicyUpdateStatus.DRAFT, updatedAt: reviewedUpdatedAt },
      data: {
        status: PolicyUpdateStatus.SENT,
        title: checked.title,
        bodyText: checked.bodyText,
        bodyHtml,
        templateId,
        sentAt,
        sentById: params.actor.id,
        recipientCount: expansion.recipients.length,
      },
    })
  })
  if (claimed.count !== 1) {
    throw new AppError(
      'STALE_STATE',
      'This policy update draft was changed, sent or discarded since you opened it. Reload and review it again.',
      { statusCode: 409 },
    )
  }

  const eventDedupeKey = `policy-update:${params.draftId}`

  try {
    const bulkResult = await sendBulkMemberNotification({
      actor: params.actor,
      eventType: NotificationEventType.POLICY_UPDATE,
      title: checked.title,
      message: checked.bodyText,
      eventDedupeKey,
      memberLinkPath: '',
      templateId,
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      audience: { type: NotificationAudienceType.ALL_ACTIVE_MEMBERS },
      expectedRecipientCount: params.expectedRecipientCount,
      deferEmailDispatch: params.deferEmailDispatch,
    })

    const changes = parsePolicyChanges(existing.changes)
    await prisma.$transaction(async (tx) => {
      await tx.policyUpdateDraft.update({
        where: { id: params.draftId },
        data: {
          campaignId: bulkResult.campaignId,
          recipientCount: bulkResult.recipientCount,
        },
      })
      await recordAuditEvent(
        {
          actorId: params.actor.id,
          actorRole: params.actor.role,
          action: AuditAction.POLICY_NOTICE_SENT,
          entityType: 'PolicyUpdateDraft',
          entityId: params.draftId,
          outcome: AuditOutcome.SUCCESS,
          metadata: {
            campaignId: bulkResult.campaignId,
            recipientCount: bulkResult.recipientCount,
            enqueuedInAppCount: bulkResult.enqueuedInAppCount,
            enqueuedEmailCount: bulkResult.enqueuedEmailCount,
            changesCount: changes.length,
            templateId,
          },
        },
        tx,
      )
    })

    return {
      draftId: params.draftId,
      campaignId: bulkResult.campaignId,
      recipientCount: bulkResult.recipientCount,
      enqueuedInAppCount: bulkResult.enqueuedInAppCount,
      enqueuedEmailCount: bulkResult.enqueuedEmailCount,
      sentAt: sentAt.toISOString(),
    }
  } catch (error) {
    // Put the draft back to DRAFT so the admin can send it again. This is safe even when some
    // recipients were already notified: notification rows are unique per
    // (dedupeKey, recipient, channel) and every attempt uses the same `policy-update:<draftId>`
    // key, so a re-send only reaches the members the failed attempt missed. Leaving the draft
    // SENT without a campaign would strand the remaining members with no way to finish the send.
    await prisma.policyUpdateDraft
      .updateMany({
        where: { id: params.draftId, status: PolicyUpdateStatus.SENT, campaignId: null },
        data: {
          status: PolicyUpdateStatus.DRAFT,
          sentAt: null,
          sentById: null,
          recipientCount: null,
        },
      })
      .catch(() => undefined)
    throw error
  }
}

/** Retries a single failed email notification row belonging to a sent policy-update draft. */
export async function retryPolicyUpdateEmail(params: {
  actor: StaffActor
  draftId: string
  notificationId: string
}) {
  const draft = await prisma.policyUpdateDraft.findUnique({
    where: { id: params.draftId },
    select: { id: true, status: true, campaignId: true },
  })
  if (!draft) {
    throw new AppError('NOT_FOUND', 'Policy update draft not found.', { statusCode: 404 })
  }
  if (draft.status !== PolicyUpdateStatus.SENT || !draft.campaignId) {
    throw new AppError('INVALID_STATE', 'Only sent policy updates have email deliveries to retry.', {
      statusCode: 400,
    })
  }
  return retryCampaignEmail({
    actor: params.actor,
    campaignId: draft.campaignId,
    notificationId: params.notificationId,
  })
}
