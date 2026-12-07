/**
 * Notification outbox (P4-02).
 *
 * `enqueueNotifications(db, input)` writes one row per recipient and channel. Call it with the
 * business transaction's client: the rows commit (or roll back) together with the change they
 * describe, and nothing here talks to the email provider, so a provider outage can never undo or
 * half-apply a financial change.
 *
 * Email rows start PENDING. They are sent after the response by `after()` (Next.js) when a request
 * is in progress, and otherwise — or when a send fails — by `runNotificationDispatchJob`
 * (P4-04 registers it). In-app rows are DELIVERED as soon as they are stored; the recipient's
 * `readAt` is the user-visible state.
 */
import { after } from 'next/server'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { NotificationChannel, NotificationStatus } from '@/generated/prisma/enums'
import { getCatalogueEntry } from './catalogue'
import { recipientMatchesAudience, resolveRecipientLink, isEmailRetryDue, MAX_EMAIL_ATTEMPTS } from './rules'
import { renderNotificationEmail } from './templates/notification-email'
import {
  type ResolvedTemplate,
  getAppBaseUrl,
  renderResolvedTemplate,
  resolveTemplateForNotification,
} from './templates/template.service'
import { deliverEmailNotification } from './channels/email.channel'
import type { EnqueueResult, NotificationDb, NotificationInput } from './types'

const MAX_TITLE = 200
const MAX_MESSAGE = 4000
const MAX_INLINE_EMAIL_DISPATCH = 25
const IN_APP_NOTICE = 'You can also see this message under Notifications when you sign in.'

interface RenderedEmailRow {
  subject: string
  body: string
  templateId: string | null
  templateVersionId: string | null
  variables: Prisma.InputJsonValue | undefined
}

/**
 * Email for one recipient (P4-03): the event's template with the base variables and the sender's
 * allowlisted extras. Any template problem (an unknown variable from a sender, a broken stored
 * revision) falls back to the built-in layout so the member still gets the message.
 */
function renderEmailRow(
  template: ResolvedTemplate,
  input: NotificationInput,
  params: { recipientName: string; title: string; message: string; linkPath: string | null; label: string; alsoInApp: boolean },
): RenderedEmailRow {
  const appUrl = getAppBaseUrl()
  try {
    const rendered = renderResolvedTemplate(template, {
      ...(input.variables ?? {}),
      recipientName: params.recipientName,
      title: params.title,
      message: params.message,
      actionUrl: params.linkPath ? `${appUrl}${params.linkPath}` : '',
      eventLabel: params.label,
      inAppNotice: params.alsoInApp ? IN_APP_NOTICE : '',
      appUrl,
    })
    return {
      subject: rendered.subject,
      body: rendered.html,
      templateId: rendered.templateId,
      templateVersionId: rendered.templateVersionId,
      variables: input.variables ? (rendered.variables as Prisma.InputJsonValue) : undefined,
    }
  } catch (error) {
    console.error('Email template could not be rendered; using the built-in layout', {
      event: input.event,
      templateId: template.templateId,
      error: (error as Error)?.message,
    })
    return {
      subject: `${params.title} – Crystal Kairos`,
      body: renderNotificationEmail({
        recipientName: params.recipientName,
        title: params.title,
        message: params.message,
        actionPath: params.linkPath,
        label: params.label,
        alsoInApp: params.alsoInApp,
      }),
      templateId: null,
      templateVersionId: null,
      variables: undefined,
    }
  }
}

function clip(text: string, max: number): string {
  const t = text.trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/**
 * Stores the notifications for one or more events. Idempotent per `dedupeKey` + recipient +
 * channel. Returns the ids of the rows it created (existing duplicates are not returned).
 */
export async function enqueueNotifications(
  db: NotificationDb,
  inputs: NotificationInput | NotificationInput[],
): Promise<EnqueueResult> {
  const list = (Array.isArray(inputs) ? inputs : [inputs]).filter((i) => i.recipientIds.length > 0)
  const result: EnqueueResult = { inAppIds: [], emailIds: [], skippedRecipientIds: [] }
  if (list.length === 0) return result

  const allIds = [...new Set(list.flatMap((i) => i.recipientIds))]
  const users = await db.user.findMany({
    where: { id: { in: allIds } },
    select: { id: true, name: true, role: true, isActive: true },
  })
  const byId = new Map(users.map((u) => [u.id, u]))

  const rows: Array<{
    type: NotificationInput['event']
    channel: NotificationChannel
    status: NotificationStatus
    recipientId: string
    triggeredBy: string | null
    subject: string
    title: string
    body: string
    linkPath: string | null
    dedupeKey: string | null
    templateId: string | null
    templateVersionId: string | null
    campaignId: string | null
    variables: Prisma.InputJsonValue | undefined
  }> = []

  // One template lookup per (event, templateId) in this call (P4-03 / P4-05); only EMAIL needs one.
  const templates = new Map<string, ResolvedTemplate>()
  for (const input of list) {
    const channels = input.channels ?? getCatalogueEntry(input.event).channels
    const cacheKey = `${input.event}:${input.templateId ?? ''}`
    if (channels.includes(NotificationChannel.EMAIL) && !templates.has(cacheKey)) {
      templates.set(cacheKey, await resolveTemplateForNotification(db, input.event, input.templateId))
    }
  }

  for (const input of list) {
    const entry = getCatalogueEntry(input.event)
    const channels = input.channels ?? entry.channels
    const title = clip(input.title, MAX_TITLE)
    const message = clip(input.message, MAX_MESSAGE)
    const cacheKey = `${input.event}:${input.templateId ?? ''}`
    for (const recipientId of new Set(input.recipientIds)) {
      const user = byId.get(recipientId)
      if (
        !user ||
        !recipientMatchesAudience(user.role, entry.audience) ||
        (user.isActive === false && !entry.allowInactiveRecipient)
      ) {
        result.skippedRecipientIds.push(recipientId)
        continue
      }
      const linkPath = resolveRecipientLink(input.link, user)
      for (const channel of channels) {
        if (channel !== NotificationChannel.IN_APP && channel !== NotificationChannel.EMAIL) continue
        const isEmail = channel === NotificationChannel.EMAIL
        const email = isEmail
          ? renderEmailRow(templates.get(cacheKey)!, input, {
              recipientName: user.name,
              title,
              message,
              linkPath,
              label: entry.label,
              alsoInApp: channels.includes(NotificationChannel.IN_APP),
            })
          : null
        rows.push({
          type: input.event,
          channel,
          status: isEmail ? NotificationStatus.PENDING : NotificationStatus.DELIVERED,
          recipientId,
          triggeredBy: input.triggeredBy ?? null,
          subject: email?.subject ?? `${title} – Crystal Kairos`,
          title,
          body: email?.body ?? message,
          linkPath,
          dedupeKey: input.dedupeKey ?? null,
          templateId: email?.templateId ?? null,
          templateVersionId: email?.templateVersionId ?? null,
          campaignId: input.campaignId ?? null,
          variables: email?.variables,
        })
      }
    }
  }

  if (result.skippedRecipientIds.length > 0) {
    console.warn('Notification recipients skipped by audience rules', {
      events: [...new Set(list.map((i) => i.event))],
      count: result.skippedRecipientIds.length,
    })
  }
  if (rows.length === 0) return result

  const created = await db.notification.createManyAndReturn({
    data: rows,
    skipDuplicates: true,
    select: { id: true, channel: true },
  })
  for (const row of created) {
    if (row.channel === NotificationChannel.EMAIL) result.emailIds.push(row.id)
    else result.inAppIds.push(row.id)
  }

  const shouldDefer = list.every((i) => i.deferEmailDispatch === true)
  if (!shouldDefer && result.emailIds.length > 0) {
    // Dispatch small batches inline via `after()`; larger batches leave the rest PENDING for `runNotificationDispatchJob`.
    scheduleEmailDispatch(result.emailIds.slice(0, MAX_INLINE_EMAIL_DISPATCH))
  }
  return result
}

/**
 * Sends the given email rows after the current request's response (Next.js `after`). Outside a
 * request (tests, scripts) nothing happens here; the dispatch job sends them later.
 */
export function scheduleEmailDispatch(emailIds: string[]): void {
  if (emailIds.length === 0) return
  try {
    after(async () => {
      await dispatchNotificationEmails({ ids: emailIds })
    })
  } catch {
    // No request scope: leave the rows PENDING for runNotificationDispatchJob.
  }
}

export interface DispatchSummary {
  attempted: number
  sent: number
  failed: number
}

/**
 * Sends PENDING email rows (by id, or the oldest pending/retry-due rows). Rows claimed by another
 * dispatcher are skipped. Never throws because of the provider.
 */
export async function dispatchNotificationEmails(
  options: { ids?: string[]; now?: Date; limit?: number } = {},
): Promise<DispatchSummary> {
  const now = options.now ?? new Date()
  const limit = options.limit ?? 100
  const summary: DispatchSummary = { attempted: 0, sent: 0, failed: 0 }

  const candidates = await prisma.notification.findMany({
    where: {
      channel: NotificationChannel.EMAIL,
      ...(options.ids ? { id: { in: options.ids } } : {}),
      OR: [
        { status: NotificationStatus.PENDING },
        { status: NotificationStatus.FAILED, retryable: true, attemptCount: { lt: MAX_EMAIL_ATTEMPTS } },
      ],
    },
    select: { id: true, status: true, attemptCount: true, lastAttemptAt: true, retryable: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })

  for (const row of candidates) {
    if (row.status === NotificationStatus.FAILED && !isEmailRetryDue(row, now)) continue
    summary.attempted++
    try {
      const res = await deliverEmailNotification(row.id)
      if (res.success) summary.sent++
      else summary.failed++
    } catch (error) {
      summary.failed++
      console.error('Notification email dispatch failed', { notificationId: row.id, error: (error as Error)?.message })
    }
  }
  return summary
}

/**
 * Job function (P4-04 registers it): sends pending emails and retries failed ones whose back-off
 * has passed. Idempotent; takes `{ now }`.
 */
export async function runNotificationDispatchJob(options: { now?: Date; limit?: number } = {}) {
  return dispatchNotificationEmails({ now: options.now, limit: options.limit ?? 500 })
}

/**
 * Best-effort notification outside a transaction: stores the rows and dispatches the emails.
 * Never throws — a notification failure must not fail the business action that triggered it.
 */
export async function notify(inputs: NotificationInput | NotificationInput[]): Promise<EnqueueResult | null> {
  try {
    return await enqueueNotifications(prisma, inputs)
  } catch (error) {
    console.error('Notification could not be stored', { error: (error as Error)?.message })
    return null
  }
}

/**
 * Enqueue inside a business transaction without ever failing it: a notification problem
 * (e.g. a bad input) is logged and the transaction continues. Uses a savepoint so a failed
 * insert does not abort the surrounding PostgreSQL transaction.
 */
export async function enqueueNotificationsSafely(
  tx: NotificationDb,
  inputs: NotificationInput | NotificationInput[],
): Promise<EnqueueResult | null> {
  const db = tx as typeof prisma
  try {
    await db.$executeRawUnsafe('SAVEPOINT notification_enqueue')
  } catch {
    // Not inside a transaction (plain client): fall back to a normal best-effort enqueue.
    return notify(inputs)
  }
  try {
    const res = await enqueueNotifications(tx, inputs)
    await db.$executeRawUnsafe('RELEASE SAVEPOINT notification_enqueue')
    return res
  } catch (error) {
    await db.$executeRawUnsafe('ROLLBACK TO SAVEPOINT notification_enqueue').catch(() => undefined)
    console.error('Notification could not be stored', { error: (error as Error)?.message })
    return null
  }
}
