/**
 * Email-template store (P4-03). Server-only (no 'use server').
 *
 * - A template's content lives in immutable revisions (`NotificationTemplateVersion`); the
 *   template row mirrors its current revision. Sent notifications keep their own rendered body and
 *   point at the revision they used, so editing a template never changes an already-sent message.
 * - Catalogue events use, in order: the template assigned to the event → the stored "standard"
 *   system template → the code default (`system/defaults.ts`).
 * - Account emails (membership decisions, activation) use their system template by key.
 * - System templates cannot be deleted; other templates are archived (soft delete) and must not
 *   be assigned to any event at the time.
 */
import { Prisma } from '@/generated/prisma/client'
import { NotificationEventType } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AppError } from '@/lib/errors/app-error'
import { AuditAction, recordAuditEvent } from '@/lib/services/audit.service'
import type { StaffActor } from '@/lib/authz/guards'
import type { NotificationDb, SendEmailResult } from '../types'
import { sendEmail } from '../channels/email.channel'
import { type TemplateContent, templateContentSchema, validateTemplateContent, TEMPLATE_LIMITS } from './blocks'
import { type RenderedEmail, renderEmailTemplate } from './renderer'
import {
  type AccountEmailKey,
  type TemplateScope,
  assertAllowedVariables,
  getSampleVariables,
  isAssignableEvent,
  redactSensitiveVariables,
  scopeOf,
} from './variables'
import { getAppBaseUrl } from './notification-email'
import { SYSTEM_TEMPLATES, SYSTEM_TEMPLATE_KEYS, type SystemTemplateKey } from './system/defaults'

type Tx = Prisma.TransactionClient

export { getAppBaseUrl }

/** The template a message will be rendered from. `versionId` null = code default. */
export interface ResolvedTemplate {
  templateId: string | null
  versionId: string | null
  version: number | null
  content: TemplateContent
  scope: TemplateScope
}

function contentFromRow(row: { subject: string; previewText: string | null; blocks: Prisma.JsonValue }): TemplateContent {
  return templateContentSchema.parse({ subject: row.subject, previewText: row.previewText, blocks: row.blocks })
}

async function currentVersionOf(
  db: NotificationDb,
  where: Prisma.NotificationTemplateWhereInput,
): Promise<ResolvedTemplate | null> {
  const template = await db.notificationTemplate.findFirst({
    where: { ...where, archivedAt: null, currentVersion: { gt: 0 } },
    select: { id: true, systemKey: true, eventType: true, currentVersion: true },
  })
  if (!template) return null
  const version = await db.notificationTemplateVersion.findUnique({
    where: { templateId_version: { templateId: template.id, version: template.currentVersion } },
  })
  if (!version) return null
  return {
    templateId: template.id,
    versionId: version.id,
    version: version.version,
    content: contentFromRow(version),
    scope: scopeOf(template),
  }
}

function codeDefault(key: SystemTemplateKey): ResolvedTemplate {
  const def = SYSTEM_TEMPLATES[key]
  return {
    templateId: null,
    versionId: null,
    version: null,
    content: def.content,
    scope: scopeOf({ systemKey: def.key, eventType: def.eventType }),
  }
}

/** Template used for a catalogue event's emails. Falls back to the code default on any error. */
export async function resolveEventTemplate(db: NotificationDb, event: NotificationEventType): Promise<ResolvedTemplate> {
  const defaultSystemKey: SystemTemplateKey =
    event === NotificationEventType.POLICY_UPDATE ? 'policy-update' : 'standard'
  try {
    const assignment = await db.notificationTemplateAssignment.findUnique({
      where: { eventType: event },
      select: { templateId: true },
    })
    if (assignment) {
      const assigned = await currentVersionOf(db, { id: assignment.templateId })
      if (assigned) return { ...assigned, scope: { kind: 'event', event } }
    }
    if (defaultSystemKey !== 'standard') {
      const eventDefault = await currentVersionOf(db, { systemKey: defaultSystemKey })
      if (eventDefault) return { ...eventDefault, scope: { kind: 'event', event } }
    }
    const standard = await currentVersionOf(db, { systemKey: 'standard' })
    if (standard && defaultSystemKey === 'standard') return { ...standard, scope: { kind: 'event', event } }
  } catch (error) {
    console.error('Email template lookup failed; using the built-in template', {
      event,
      error: (error as Error)?.message,
    })
  }
  return { ...codeDefault(defaultSystemKey), scope: { kind: 'event', event } }
}

/**
 * Resolves a specific template override if active and compatible with `event` (general or matching
 * event scope), falling back to `resolveEventTemplate`. Used by P4-05 custom/bulk campaigns.
 */
export async function resolveTemplateForNotification(
  db: NotificationDb,
  event: NotificationEventType,
  templateId?: string | null,
): Promise<ResolvedTemplate> {
  if (templateId) {
    try {
      const explicit = await currentVersionOf(db, { id: templateId })
      if (
        explicit &&
        explicit.scope.kind !== 'account' &&
        (explicit.scope.kind === 'general' || explicit.scope.event === event)
      ) {
        return { ...explicit, scope: { kind: 'event', event } }
      }
    } catch (error) {
      console.error('Explicit email template lookup failed; falling back to event template', {
        event,
        templateId,
        error: (error as Error)?.message,
      })
    }
  }
  return resolveEventTemplate(db, event)
}

/** Validates an admin-chosen template override for a campaign (throws AppError if missing/incompatible). */
export async function assertCampaignTemplateCompatible(
  db: NotificationDb,
  event: NotificationEventType,
  templateId: string,
): Promise<{ id: string; name: string }> {
  const template = await db.notificationTemplate.findFirst({
    where: { id: templateId, archivedAt: null, currentVersion: { gt: 0 } },
    select: { id: true, name: true, systemKey: true, eventType: true },
  })
  if (!template) {
    throw new AppError('NOT_FOUND', 'The selected email template was not found.', { statusCode: 404 })
  }
  const scope = scopeOf(template)
  if (scope.kind === 'account' || (scope.kind === 'event' && scope.event !== event)) {
    throw new AppError(
      'TEMPLATE_EVENT_MISMATCH',
      'Only general templates or templates made for this announcement type can be used.',
      { statusCode: 400 },
    )
  }
  return { id: template.id, name: template.name }
}

export async function resolveAccountTemplate(db: NotificationDb, key: AccountEmailKey): Promise<ResolvedTemplate> {
  try {
    const stored = await currentVersionOf(db, { systemKey: key })
    if (stored) return stored
  } catch (error) {
    console.error('Email template lookup failed; using the built-in template', { key, error: (error as Error)?.message })
  }
  return codeDefault(key)
}

export interface TemplateRenderResult extends RenderedEmail {
  templateId: string | null
  templateVersionId: string | null
  /** Snapshot for the notification row (sensitive values redacted). */
  variables: Record<string, string>
}

/** Renders a resolved template with allowlisted variables (throws `INVALID_TEMPLATE_VARIABLE`). */
export function renderResolvedTemplate(
  resolved: ResolvedTemplate,
  rawVariables: Record<string, unknown>,
): TemplateRenderResult {
  const variables = assertAllowedVariables(resolved.scope, rawVariables)
  const rendered = renderEmailTemplate(resolved.content, variables, { appUrl: getAppBaseUrl() })
  return {
    ...rendered,
    templateId: resolved.templateId,
    templateVersionId: resolved.versionId,
    variables: redactSensitiveVariables(resolved.scope, variables),
  }
}

/** Preview with sample data only (never live member data). */
export function renderTemplatePreview(content: TemplateContent, scope: TemplateScope): RenderedEmail {
  return renderEmailTemplate(content, getSampleVariables(scope), { appUrl: getAppBaseUrl() })
}

/**
 * Sends an account email (membership decisions, activation links) through its system template.
 * Same behaviour as `sendEmail` (one recipient, row first, then delivery).
 */
export async function sendAccountEmail(params: {
  key: AccountEmailKey
  to: string
  recipientId: string
  type: NotificationEventType
  variables: Record<string, string>
  triggeredBy?: string
}): Promise<SendEmailResult> {
  const resolved = await resolveAccountTemplate(prisma, params.key)
  const rendered = renderResolvedTemplate(resolved, { appUrl: getAppBaseUrl(), ...params.variables })
  return sendEmail({
    to: params.to,
    subject: rendered.subject,
    html: rendered.html,
    recipientId: params.recipientId,
    type: params.type,
    templateId: rendered.templateId ?? undefined,
    templateVersionId: rendered.templateVersionId ?? undefined,
    variables: rendered.variables,
    triggeredBy: params.triggeredBy,
  })
}

// ---------------------------------------------------------------------------------------------
// Administration (NOTIFICATIONS_MANAGE; the actions check the permission)
// ---------------------------------------------------------------------------------------------

const nameSchema = (value: string) => {
  const name = value.trim()
  if (name.length < 3 || name.length > TEMPLATE_LIMITS.name) {
    throw new AppError('VALIDATION_ERROR', `The name must be 3–${TEMPLATE_LIMITS.name} characters.`, {
      fieldErrors: { name: ['Enter a name of 3 or more characters.'] },
    })
  }
  return name
}

function cleanDescription(value: string | null | undefined): string | null {
  const d = (value ?? '').trim()
  if (d.length > TEMPLATE_LIMITS.description) {
    throw new AppError('VALIDATION_ERROR', `The description can be at most ${TEMPLATE_LIMITS.description} characters.`)
  }
  return d || null
}

/** Validates content for a scope; throws `INVALID_TEMPLATE` listing every problem. */
export function assertValidContent(content: unknown, scope: TemplateScope): { content: TemplateContent; variables: string[] } {
  const res = validateTemplateContent(content, scope)
  if (!res.ok) {
    throw new AppError('INVALID_TEMPLATE', res.errors[0] ?? 'The template is not valid.', {
      fieldErrors: { template: res.errors },
    })
  }
  return { content: templateContentSchema.parse(content), variables: res.variables }
}

function compiledHtml(content: TemplateContent, scope: TemplateScope): string {
  return renderTemplatePreview(content, scope).html
}

async function rethrowNameTaken<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError('TEMPLATE_NAME_TAKEN', 'Another template already uses this name.', {
        fieldErrors: { name: ['Another template already uses this name.'] },
      })
    }
    throw error
  }
}

async function insertTemplate(
  tx: Tx,
  params: {
    actorId: string | null
    name: string
    description: string | null
    eventType: NotificationEventType | null
    systemKey: string | null
    isSystem: boolean
    content: TemplateContent
    variables: string[]
    scope: TemplateScope
  },
) {
  const template = await rethrowNameTaken(() =>
    tx.notificationTemplate.create({
      data: {
        name: params.name,
        description: params.description,
        eventType: params.eventType,
        systemKey: params.systemKey,
        isSystem: params.isSystem,
        subject: params.content.subject,
        previewText: params.content.previewText ?? null,
        blocks: params.content.blocks as Prisma.InputJsonValue,
        htmlBody: compiledHtml(params.content, params.scope),
        variables: params.variables,
        currentVersion: 1,
        createdById: params.actorId,
        updatedById: params.actorId,
      },
    }),
  )
  await tx.notificationTemplateVersion.create({
    data: {
      templateId: template.id,
      version: 1,
      subject: params.content.subject,
      previewText: params.content.previewText ?? null,
      blocks: params.content.blocks as Prisma.InputJsonValue,
      variables: params.variables,
      createdById: params.actorId,
    },
  })
  return template
}

/**
 * Stores the code defaults as system templates (version 1) when missing. Idempotent and safe to
 * run concurrently (unique `systemKey`; a lost race is ignored).
 */
export async function ensureSystemTemplates(): Promise<number> {
  const existing = await prisma.notificationTemplate.findMany({
    where: { systemKey: { in: SYSTEM_TEMPLATE_KEYS } },
    select: { systemKey: true },
  })
  const have = new Set(existing.map((e) => e.systemKey))
  let created = 0
  for (const key of SYSTEM_TEMPLATE_KEYS) {
    if (have.has(key)) continue
    const def = SYSTEM_TEMPLATES[key]
    const scope = scopeOf({ systemKey: def.key, eventType: def.eventType })
    const { content, variables } = assertValidContent(def.content, scope)
    try {
      await prisma.$transaction(async (tx) => {
        // A user template may already use the default name: keep it unique.
        const clash = await tx.notificationTemplate.findUnique({ where: { name: def.name }, select: { id: true } })
        await insertTemplate(tx, {
          actorId: null,
          name: clash ? `${def.name} (system)` : def.name,
          description: def.description,
          eventType: def.eventType,
          systemKey: def.key,
          isSystem: true,
          content,
          variables,
          scope,
        })
      })
      created++
    } catch (error) {
      if (error instanceof AppError && error.code === 'TEMPLATE_NAME_TAKEN') continue
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue
      throw error
    }
  }
  return created
}

export interface TemplateListItem {
  id: string
  name: string
  description: string | null
  isSystem: boolean
  systemKey: string | null
  eventType: NotificationEventType | null
  scope: TemplateScope
  subject: string
  currentVersion: number
  updatedAt: Date
  assignedEvents: NotificationEventType[]
}

export async function listTemplates(): Promise<TemplateListItem[]> {
  const rows = await prisma.notificationTemplate.findMany({
    where: { archivedAt: null },
    orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      isSystem: true,
      systemKey: true,
      eventType: true,
      subject: true,
      currentVersion: true,
      updatedAt: true,
      assignments: { select: { eventType: true } },
    },
  })
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isSystem: r.isSystem,
    systemKey: r.systemKey,
    eventType: r.eventType,
    scope: scopeOf(r),
    subject: r.subject,
    currentVersion: r.currentVersion,
    updatedAt: r.updatedAt,
    assignedEvents: r.assignments.map((a) => a.eventType),
  }))
}

export async function listAssignments(): Promise<Array<{ eventType: NotificationEventType; templateId: string; templateName: string }>> {
  const rows = await prisma.notificationTemplateAssignment.findMany({
    select: { eventType: true, templateId: true, template: { select: { name: true } } },
    orderBy: { eventType: 'asc' },
  })
  return rows.map((r) => ({ eventType: r.eventType, templateId: r.templateId, templateName: r.template.name }))
}

export interface TemplateDetail extends TemplateListItem {
  content: TemplateContent
  versions: Array<{ id: string; version: number; subject: string; createdAt: Date; createdByName: string | null }>
}

export async function getTemplateDetail(id: string): Promise<TemplateDetail | null> {
  const row = await prisma.notificationTemplate.findFirst({
    where: { id, archivedAt: null },
    include: {
      assignments: { select: { eventType: true } },
      versions: { orderBy: { version: 'desc' }, take: 50 },
    },
  })
  if (!row) return null
  const authorIds = [...new Set(row.versions.map((v) => v.createdById).filter((x): x is string => !!x))]
  const authors = authorIds.length
    ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } })
    : []
  const nameById = new Map(authors.map((a) => [a.id, a.name]))
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    systemKey: row.systemKey,
    eventType: row.eventType,
    scope: scopeOf(row),
    subject: row.subject,
    currentVersion: row.currentVersion,
    updatedAt: row.updatedAt,
    assignedEvents: row.assignments.map((a) => a.eventType),
    content: contentFromRow(row),
    versions: row.versions.map((v) => ({
      id: v.id,
      version: v.version,
      subject: v.subject,
      createdAt: v.createdAt,
      createdByName: v.createdById ? (nameById.get(v.createdById) ?? null) : null,
    })),
  }
}

export async function getTemplateVersionContent(
  templateId: string,
  versionId: string,
): Promise<{ content: TemplateContent; scope: TemplateScope; version: number } | null> {
  const v = await prisma.notificationTemplateVersion.findFirst({
    where: { id: versionId, templateId },
    include: { template: { select: { systemKey: true, eventType: true } } },
  })
  if (!v) return null
  return { content: contentFromRow(v), scope: scopeOf(v.template), version: v.version }
}

function audit(
  tx: Tx,
  actor: StaffActor,
  action: string,
  templateId: string | null,
  metadata: Record<string, unknown>,
) {
  return recordAuditEvent(
    { actorId: actor.id, actorRole: actor.role, action, entityType: 'NotificationTemplate', entityId: templateId, metadata },
    tx,
  )
}

/** New template for an event (its variables) or general (base variables only). */
export async function createTemplate(
  tx: Tx,
  params: { actor: StaffActor; name: string; description?: string | null; eventType: NotificationEventType | null; content: unknown },
) {
  if (params.eventType && !isAssignableEvent(params.eventType)) {
    throw new AppError('EVENT_NOT_SUPPORTED', 'Templates cannot be made for this event.')
  }
  const scope: TemplateScope = params.eventType ? { kind: 'event', event: params.eventType } : { kind: 'general' }
  const { content, variables } = assertValidContent(params.content, scope)
  const template = await insertTemplate(tx, {
    actorId: params.actor.id,
    name: nameSchema(params.name),
    description: cleanDescription(params.description),
    eventType: params.eventType,
    systemKey: null,
    isSystem: false,
    content,
    variables,
    scope,
  })
  await audit(tx, params.actor, AuditAction.NOTIFICATION_TEMPLATE_CREATED, template.id, {
    name: template.name,
    eventType: template.eventType,
    version: 1,
  })
  return template
}

/**
 * Saves a new revision. `expectedVersion` is the revision the editor loaded: a concurrent save
 * makes this one fail with `STALE_STATE` instead of silently overwriting it.
 */
export async function saveTemplateVersion(
  tx: Tx,
  params: {
    actor: StaffActor
    templateId: string
    expectedVersion: number
    name?: string
    description?: string | null
    content: unknown
  },
) {
  const template = await tx.notificationTemplate.findFirst({
    where: { id: params.templateId, archivedAt: null },
    include: { assignments: { select: { eventType: true } } },
  })
  if (!template) throw new AppError('NOT_FOUND', 'Template not found.')
  const scope = scopeOf(template)
  const { content, variables } = assertValidContent(params.content, scope)
  // A general template must stay valid for every event it is assigned to.
  for (const a of template.assignments) assertValidContent(content, { kind: 'event', event: a.eventType })

  const name = params.name !== undefined && !template.isSystem ? nameSchema(params.name) : template.name
  const description = params.description !== undefined ? cleanDescription(params.description) : template.description
  const nextVersion = params.expectedVersion + 1

  const res = await rethrowNameTaken(() =>
    tx.notificationTemplate.updateMany({
      where: { id: template.id, currentVersion: params.expectedVersion, archivedAt: null },
      data: {
        name,
        description,
        subject: content.subject,
        previewText: content.previewText ?? null,
        blocks: content.blocks as Prisma.InputJsonValue,
        htmlBody: compiledHtml(content, scope),
        variables,
        currentVersion: nextVersion,
        updatedById: params.actor.id,
      },
    }),
  )
  if (res.count !== 1) {
    throw new AppError('STALE_STATE', 'Someone else saved this template meanwhile. Reload it and try again.', {
      statusCode: 409,
    })
  }
  const version = await tx.notificationTemplateVersion.create({
    data: {
      templateId: template.id,
      version: nextVersion,
      subject: content.subject,
      previewText: content.previewText ?? null,
      blocks: content.blocks as Prisma.InputJsonValue,
      variables,
      createdById: params.actor.id,
    },
  })
  await audit(tx, params.actor, AuditAction.NOTIFICATION_TEMPLATE_UPDATED, template.id, {
    name,
    fromVersion: params.expectedVersion,
    version: nextVersion,
    isSystem: template.isSystem,
  })
  return version
}

/** Saves the code default of a system template as a new revision. */
export async function restoreSystemDefault(tx: Tx, params: { actor: StaffActor; templateId: string; expectedVersion: number }) {
  const template = await tx.notificationTemplate.findFirst({
    where: { id: params.templateId, archivedAt: null },
    select: { systemKey: true },
  })
  if (!template?.systemKey || !(template.systemKey in SYSTEM_TEMPLATES)) {
    throw new AppError('NOT_A_SYSTEM_TEMPLATE', 'Only system templates have a default to restore.')
  }
  return saveTemplateVersion(tx, {
    actor: params.actor,
    templateId: params.templateId,
    expectedVersion: params.expectedVersion,
    content: SYSTEM_TEMPLATES[template.systemKey as SystemTemplateKey].content,
  })
}

/** Copy of a template's current revision as a new, non-system template. */
export async function duplicateTemplate(tx: Tx, params: { actor: StaffActor; templateId: string; name: string }) {
  const source = await tx.notificationTemplate.findFirst({ where: { id: params.templateId, archivedAt: null } })
  if (!source) throw new AppError('NOT_FOUND', 'Template not found.')
  const scope = scopeOf(source)
  if (scope.kind === 'account') {
    throw new AppError(
      'CANNOT_DUPLICATE_ACCOUNT_EMAIL',
      'Account emails (membership and activation) exist once; edit the system template instead.',
    )
  }
  const { content, variables } = assertValidContent(contentFromRow(source), scope)
  const copy = await insertTemplate(tx, {
    actorId: params.actor.id,
    name: nameSchema(params.name),
    description: source.description,
    // The standard system template is general (eventType null); copies keep the source's scope.
    eventType: scope.kind === 'event' ? scope.event : null,
    systemKey: null,
    isSystem: false,
    content,
    variables,
    scope,
  })
  await audit(tx, params.actor, AuditAction.NOTIFICATION_TEMPLATE_DUPLICATED, copy.id, {
    sourceTemplateId: source.id,
    sourceVersion: source.currentVersion,
    name: copy.name,
  })
  return copy
}

/** Soft-deletes a non-system template that is not assigned to any event. */
export async function archiveTemplate(tx: Tx, params: { actor: StaffActor; templateId: string }) {
  const template = await tx.notificationTemplate.findFirst({
    where: { id: params.templateId, archivedAt: null },
    include: { assignments: { select: { eventType: true } } },
  })
  if (!template) throw new AppError('NOT_FOUND', 'Template not found.')
  if (template.isSystem) {
    throw new AppError('SYSTEM_TEMPLATE_PROTECTED', 'System templates cannot be deleted. You can edit or duplicate them.')
  }
  if (template.assignments.length > 0) {
    throw new AppError(
      'TEMPLATE_IN_USE',
      'This template is used by an event. Choose another template for those events first.',
    )
  }
  const archivedAt = new Date()
  const res = await tx.notificationTemplate.updateMany({
    where: { id: template.id, archivedAt: null },
    // Free the unique name for new templates; the row and its revisions stay for sent messages.
    data: { archivedAt, name: `${template.name} [deleted ${template.id.slice(0, 8)}]`, updatedById: params.actor.id },
  })
  if (res.count !== 1) throw new AppError('STALE_STATE', 'This template was already changed. Reload and try again.')
  await audit(tx, params.actor, AuditAction.NOTIFICATION_TEMPLATE_DELETED, template.id, { name: template.name })
}

/**
 * Chooses the template for an event's emails (`templateId` null = back to the system default).
 * The template must be for that event or general, and valid for the event's variables.
 */
export async function assignTemplate(
  tx: Tx,
  params: { actor: StaffActor; eventType: NotificationEventType; templateId: string | null },
) {
  if (!isAssignableEvent(params.eventType)) {
    throw new AppError('EVENT_NOT_SUPPORTED', 'This event does not send emails through templates.')
  }
  const before = await tx.notificationTemplateAssignment.findUnique({ where: { eventType: params.eventType } })
  if (params.templateId === null) {
    if (before) await tx.notificationTemplateAssignment.delete({ where: { eventType: params.eventType } })
  } else {
    const template = await tx.notificationTemplate.findFirst({ where: { id: params.templateId, archivedAt: null } })
    if (!template) throw new AppError('NOT_FOUND', 'Template not found.')
    const scope = scopeOf(template)
    if (scope.kind === 'account' || (scope.kind === 'event' && scope.event !== params.eventType)) {
      throw new AppError('TEMPLATE_EVENT_MISMATCH', 'This template was made for a different event.')
    }
    assertValidContent(contentFromRow(template), { kind: 'event', event: params.eventType })
    await tx.notificationTemplateAssignment.upsert({
      where: { eventType: params.eventType },
      create: { eventType: params.eventType, templateId: template.id, assignedById: params.actor.id },
      update: { templateId: template.id, assignedById: params.actor.id, assignedAt: new Date() },
    })
  }
  await audit(tx, params.actor, AuditAction.NOTIFICATION_TEMPLATE_ASSIGNED, params.templateId ?? before?.templateId ?? null, {
    eventType: params.eventType,
    fromTemplateId: before?.templateId ?? null,
    toTemplateId: params.templateId,
  })
}

/**
 * Sends a test of the given content (or the template's current revision) to the actor's own
 * address, rendered with sample data. Never uses live member data.
 */
export async function sendTemplateTest(params: { actor: StaffActor; templateId: string; content?: unknown }) {
  const template = await prisma.notificationTemplate.findFirst({ where: { id: params.templateId, archivedAt: null } })
  if (!template) throw new AppError('NOT_FOUND', 'Template not found.')
  const scope = scopeOf(template)
  const { content } = assertValidContent(params.content ?? contentFromRow(template), scope)
  const me = await prisma.user.findUnique({ where: { id: params.actor.id }, select: { email: true } })
  if (!me?.email) throw new AppError('NO_EMAIL', 'Your account has no email address.')
  const rendered = renderTemplatePreview(content, scope)
  const res = await sendEmail({
    to: me.email,
    subject: `[Test] ${rendered.subject}`,
    html: rendered.html,
    recipientId: params.actor.id,
    type: NotificationEventType.CUSTOM,
    templateId: template.id,
    triggeredBy: params.actor.id,
  })
  await recordAuditEvent({
    actorId: params.actor.id,
    actorRole: params.actor.role,
    action: AuditAction.NOTIFICATION_TEMPLATE_TEST_SENT,
    entityType: 'NotificationTemplate',
    entityId: template.id,
    metadata: { version: template.currentVersion, delivered: res.success },
  })
  return res
}
