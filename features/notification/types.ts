import type { NotificationChannel, NotificationEventType } from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'
import type { prisma } from '@/lib/prisma'

/** The default client or an interactive-transaction client. */
export type NotificationDb = typeof prisma | Prisma.TransactionClient

export interface SendEmailOptions {
  /**
   * One address only. A notification row belongs to exactly one recipient (P4-02); use
   * `notify` / `enqueueNotifications` with several recipient ids to reach several people.
   */
  to: string | string[]
  subject: string
  html: string
  recipientId: string
  type: NotificationEventType
  templateId?: string
  /** P4-03: template revision the html was rendered from. */
  templateVersionId?: string
  variables?: Record<string, string>
  triggeredBy?: string
  notificationId?: string
  throwOnError?: boolean
}

export interface SendEmailResult {
  success: boolean
  notificationId?: string
  notificationIds?: string[]
  externalId?: string
  error?: string
}

export interface TemplateVariables {
  [key: string]: string
}

/**
 * Where a notification leads inside the app. Each recipient gets the link that fits their role:
 * - `member`: path under the recipient's own dashboard, e.g. `loans/<id>` → /dashboard/<memberId>/loans/<id>
 *   ('' for the dashboard home);
 * - `staff`: an absolute admin path, e.g. `/admin/recovery/<id>`;
 * - `account`: an absolute path for any role, e.g. `/security`.
 */
export interface NotificationLink {
  member?: string
  staff?: string
  account?: string
}

export interface NotificationInput {
  event: NotificationEventType
  /** One notification (per channel) is created for each recipient. */
  recipientIds: string[]
  /** Short headline (in-app title and email subject). */
  title: string
  /** Plain text; blank lines separate paragraphs. Escaped when rendered. */
  message: string
  link?: NotificationLink
  /**
   * Business-event idempotency key, e.g. `payment-confirmed:<submissionId>`. The same key never
   * creates a second notification for the same recipient and channel.
   */
  dedupeKey?: string
  triggeredBy?: string | null
  /** Override the catalogue's default channels. */
  channels?: readonly NotificationChannel[]
  /**
   * P4-03: extra email-template variables for this event. Only keys listed for the event in
   * `templates/variables.ts` (`EVENT_EXTRA_VARIABLES`) are accepted; values are escaped.
   */
  variables?: Record<string, string>
  /**
   * P4-05: optional template override (must be active and general or scoped to `event`).
   * When omitted or invalid, falls back to the event's assigned template / standard default.
   */
  templateId?: string | null
  /** P4-05: links created notification rows to their NotificationCampaign. */
  campaignId?: string | null
  /** P4-05: skip inline `after()` dispatch (leave EMAIL rows PENDING for `runNotificationDispatchJob`). */
  deferEmailDispatch?: boolean
}

export interface EnqueueResult {
  inAppIds: string[]
  emailIds: string[]
  /** Recipients dropped by the audience rules (wrong role, inactive or unknown). */
  skippedRecipientIds: string[]
}
