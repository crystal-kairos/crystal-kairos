'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { AdminPermission, NotificationEventType } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { AppError } from '@/lib/errors/app-error'
import {
  archiveTemplate,
  assignTemplate,
  createTemplate,
  duplicateTemplate,
  ensureSystemTemplates,
  getTemplateDetail,
  getTemplateVersionContent,
  listAssignments,
  listTemplates,
  renderTemplatePreview,
  restoreSystemDefault,
  saveTemplateVersion,
  sendTemplateTest,
  type TemplateDetail,
  type TemplateListItem,
} from '@/features/notification/templates/template.service'
import { validateTemplateContent } from '@/features/notification/templates/blocks'
import { type TemplateScope, scopeOf } from '@/features/notification/templates/variables'
import type { RenderedEmail } from '@/features/notification/templates/renderer'

/*
 * Email-template editor (P4-03). Every action needs NOTIFICATIONS_MANAGE: list, preview, create,
 * edit, duplicate, delete, assign and send a test. Ids, scope and content from the browser are
 * re-validated by the service (variable allowlist, URL schemes, required variables).
 */

const BASE = '/admin/notifications/templates'

function revalidateTemplates(id?: string) {
  try {
    revalidatePath(BASE)
    if (id) revalidatePath(`${BASE}/${id}`)
  } catch {
    // outside a Next.js request (tests)
  }
}

const eventEnum = z.enum(Object.values(NotificationEventType) as [NotificationEventType, ...NotificationEventType[]])
const contentInput = z.unknown()

export interface TemplatesOverview {
  templates: TemplateListItem[]
  assignments: Array<{ eventType: NotificationEventType; templateId: string; templateName: string }>
}

export const getTemplatesOverviewAction = async () => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    await ensureSystemTemplates()
    const [templates, assignments] = await Promise.all([listTemplates(), listAssignments()])
    return { success: true as const, data: { templates, assignments } satisfies TemplatesOverview }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getTemplatesOverviewAction',
      fallbackMessage: 'Failed to load email templates.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const getTemplateAction = async (input: { id: string }) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const { id } = z.object({ id: z.string().uuid() }).parse(input)
    const detail = await getTemplateDetail(id)
    if (!detail) throw new AppError('NOT_FOUND', 'Template not found.')
    return { success: true as const, data: detail satisfies TemplateDetail }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'getTemplateAction', fallbackMessage: 'Failed to load the template.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const previewSchema = z.object({
  /** Saved template being edited (its scope applies), or a scope for a new template. */
  templateId: z.string().uuid().optional(),
  eventType: eventEnum.nullable().optional(),
  /** Preview a saved revision instead of `content`. */
  versionId: z.string().uuid().optional(),
  content: contentInput.optional(),
})

export interface TemplatePreviewResult {
  rendered: RenderedEmail | null
  errors: string[]
  variables: string[]
  version: number | null
}

/** Renders a draft (or a saved revision) with sample data and lists validation problems. */
export const previewTemplateAction = async (input: z.input<typeof previewSchema>) => {
  try {
    await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = previewSchema.parse(input)
    let scope: TemplateScope = data.eventType ? { kind: 'event', event: data.eventType } : { kind: 'general' }
    let content: unknown = data.content
    let version: number | null = null
    if (data.templateId) {
      const t = await prisma.notificationTemplate.findFirst({
        where: { id: data.templateId, archivedAt: null },
        select: { systemKey: true, eventType: true },
      })
      if (!t) throw new AppError('NOT_FOUND', 'Template not found.')
      scope = scopeOf(t)
      if (data.versionId) {
        const v = await getTemplateVersionContent(data.templateId, data.versionId)
        if (!v) throw new AppError('NOT_FOUND', 'Revision not found.')
        content = v.content
        version = v.version
      }
    }
    const check = validateTemplateContent(content, scope)
    const rendered = check.ok ? renderTemplatePreview(content as never, scope) : null
    return {
      success: true as const,
      data: { rendered, errors: check.errors, variables: check.variables, version } satisfies TemplatePreviewResult,
    }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'previewTemplateAction', fallbackMessage: 'Failed to render the preview.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const createSchema = z.object({
  name: z.string().max(200),
  description: z.string().max(1000).nullable().optional(),
  eventType: eventEnum.nullable(),
  content: contentInput,
})

export const createTemplateAction = async (input: z.input<typeof createSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = createSchema.parse(input)
    const template = await prisma.$transaction((tx) =>
      createTemplate(tx, { actor, name: data.name, description: data.description, eventType: data.eventType, content: data.content }),
    )
    revalidateTemplates(template.id)
    return { success: true as const, data: { id: template.id } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'createTemplateAction', fallbackMessage: 'Failed to create the template.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

const saveSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(0),
  name: z.string().max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  content: contentInput,
})

/** Saves a new revision; earlier revisions (and messages already sent) are unchanged. */
export const saveTemplateAction = async (input: z.input<typeof saveSchema>) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = saveSchema.parse(input)
    const version = await prisma.$transaction((tx) =>
      saveTemplateVersion(tx, {
        actor,
        templateId: data.id,
        expectedVersion: data.expectedVersion,
        name: data.name,
        description: data.description,
        content: data.content,
      }),
    )
    revalidateTemplates(data.id)
    return { success: true as const, data: { version: version.version } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'saveTemplateAction', fallbackMessage: 'Failed to save the template.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const restoreSystemTemplateAction = async (input: { id: string; expectedVersion: number }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z.object({ id: z.string().uuid(), expectedVersion: z.number().int().min(0) }).parse(input)
    const version = await prisma.$transaction((tx) =>
      restoreSystemDefault(tx, { actor, templateId: data.id, expectedVersion: data.expectedVersion }),
    )
    revalidateTemplates(data.id)
    return { success: true as const, data: { version: version.version } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'restoreSystemTemplateAction',
      fallbackMessage: 'Failed to restore the default.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const duplicateTemplateAction = async (input: { id: string; name: string }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z.object({ id: z.string().uuid(), name: z.string().max(200) }).parse(input)
    const copy = await prisma.$transaction((tx) => duplicateTemplate(tx, { actor, templateId: data.id, name: data.name }))
    revalidateTemplates(copy.id)
    return { success: true as const, data: { id: copy.id } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'duplicateTemplateAction',
      fallbackMessage: 'Failed to duplicate the template.',
    })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

export const deleteTemplateAction = async (input: { id: string }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const { id } = z.object({ id: z.string().uuid() }).parse(input)
    await prisma.$transaction((tx) => archiveTemplate(tx, { actor, templateId: id }))
    revalidateTemplates(id)
    return { success: true as const, data: { id } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'deleteTemplateAction', fallbackMessage: 'Failed to delete the template.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** `templateId: null` returns the event to the system default. */
export const assignTemplateAction = async (input: { eventType: string; templateId: string | null }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z.object({ eventType: eventEnum, templateId: z.string().uuid().nullable() }).parse(input)
    await prisma.$transaction((tx) => assignTemplate(tx, { actor, eventType: data.eventType, templateId: data.templateId }))
    revalidateTemplates(data.templateId ?? undefined)
    return { success: true as const, data: { eventType: data.eventType } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'assignTemplateAction', fallbackMessage: 'Failed to assign the template.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}

/** Sends the draft (sample data) to the signed-in staff member's own address. */
export const sendTemplateTestAction = async (input: { id: string; content?: unknown }) => {
  try {
    const actor = await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
    const data = z.object({ id: z.string().uuid(), content: contentInput.optional() }).parse(input)
    const res = await sendTemplateTest({ actor, templateId: data.id, content: data.content })
    if (!res.success) throw new AppError('EXTERNAL_SERVICE_ERROR', 'The test email could not be sent. Try again later.')
    return { success: true as const, data: { notificationId: res.notificationId ?? null } }
  } catch (error) {
    const err = toActionErrorResult(error, { actionName: 'sendTemplateTestAction', fallbackMessage: 'Failed to send the test email.' })
    return { success: false as const, error: err.error, code: err.code, fieldErrors: err.fieldErrors, correlationId: err.correlationId }
  }
}
