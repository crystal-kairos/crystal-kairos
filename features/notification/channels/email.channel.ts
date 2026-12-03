import { prisma } from '@/lib/prisma'
import {
  resend,
  getEmailFrom,
  getEmailReplyTo,
  redactErrorMessage,
} from '../providers/resend.provider'
import { SendEmailOptions, SendEmailResult } from '../types'
import { EmailDeliveryError } from '../errors'
import { MAX_EMAIL_ATTEMPTS } from '../rules'
import {
  NotificationChannel,
  NotificationStatus,
} from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'

/*
 * Email channel (P4-01, P4-02). Server-only module (no 'use server': these functions must never be
 * callable from the browser).
 *
 * One notification row = one recipient and one email. Each attempt first *claims* the row with a
 * conditional update (PENDING/FAILED + the attempt count it read), so two dispatchers never send
 * the same row twice; the provider idempotency key `notification/<id>` stays the same for every
 * retry. An accepted API call only marks the row SENT — DELIVERED comes from the signed webhook.
 */

const RETRYABLE_FROM: NotificationStatus[] = [NotificationStatus.PENDING, NotificationStatus.FAILED]

interface ClaimableEmail {
  id: string
  status: NotificationStatus
  attemptCount: number
  subject: string | null
  body: string
  externalId: string | null
}

type AttemptOutcome =
  | { kind: 'SENT'; externalId?: string }
  | { kind: 'ALREADY_DONE'; externalId?: string }
  | { kind: 'FAILED'; error: string; code: string; cause?: unknown }

async function attemptEmailDelivery(notification: ClaimableEmail, to: string): Promise<AttemptOutcome> {
  if (!RETRYABLE_FROM.includes(notification.status)) {
    return { kind: 'ALREADY_DONE', externalId: notification.externalId ?? undefined }
  }

  const now = new Date()
  const claimed = await prisma.notification.updateMany({
    where: {
      id: notification.id,
      channel: NotificationChannel.EMAIL,
      status: notification.status,
      attemptCount: notification.attemptCount,
    },
    data: { attemptCount: { increment: 1 }, lastAttemptAt: now },
  })
  if (claimed.count !== 1) {
    // Another dispatcher claimed it (or it changed state) in the meantime.
    const current = await prisma.notification.findUnique({
      where: { id: notification.id },
      select: { externalId: true },
    })
    return { kind: 'ALREADY_DONE', externalId: current?.externalId ?? undefined }
  }
  const attemptNumber = notification.attemptCount + 1

  const fail = async (code: string, rawMessage: string, cause?: unknown): Promise<AttemptOutcome> => {
    const safe = redactErrorMessage(rawMessage)
    await prisma.notification.update({
      where: { id: notification.id },
      data: {
        status: NotificationStatus.FAILED,
        errorMsg: safe,
        failureCode: code,
        failedAt: new Date(),
        retryable: attemptNumber < MAX_EMAIL_ATTEMPTS,
      },
    })
    return { kind: 'FAILED', error: safe, code, cause }
  }

  try {
    const { data, error } = await resend.emails.send(
      {
        from: getEmailFrom(),
        to: [to],
        replyTo: getEmailReplyTo(),
        subject: notification.subject ?? 'Crystal Kairos notification',
        html: notification.body,
      },
      { idempotencyKey: `notification/${notification.id}` },
    )

    if (error) return fail('RESEND_SEND_FAILED', error.message)

    await prisma.notification.update({
      where: { id: notification.id },
      data: {
        status: NotificationStatus.SENT,
        externalId: data?.id,
        sentAt: new Date(),
        errorMsg: null,
        failureCode: null,
      },
    })
    return { kind: 'SENT', externalId: data?.id }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    return fail('RESEND_REQUEST_ERROR', raw, error)
  }
}

function toResult(notificationId: string, outcome: AttemptOutcome, throwOnError?: boolean): SendEmailResult {
  if (outcome.kind === 'FAILED') {
    if (throwOnError) throw new EmailDeliveryError('RESEND_SEND_FAILED', outcome.error, outcome.cause)
    return { success: false, notificationId, error: outcome.error }
  }
  return { success: true, notificationId, externalId: outcome.externalId }
}

/**
 * Sends one stored email notification to its recipient's own address (used by the outbox
 * dispatcher). Never throws for provider errors; the row records the failure.
 */
export async function deliverEmailNotification(notificationId: string): Promise<SendEmailResult> {
  const notification = await prisma.notification.findUnique({
    where: { id: notificationId },
    select: {
      id: true,
      channel: true,
      status: true,
      attemptCount: true,
      subject: true,
      body: true,
      externalId: true,
      recipient: { select: { email: true } },
    },
  })
  if (!notification || notification.channel !== NotificationChannel.EMAIL) {
    return { success: false, error: `Notification ${notificationId} not found` }
  }
  if (!notification.recipient.email) {
    await prisma.notification.update({
      where: { id: notification.id },
      data: {
        status: NotificationStatus.FAILED,
        failureCode: 'NO_RECIPIENT_EMAIL',
        errorMsg: 'Recipient has no email address',
        failedAt: new Date(),
        retryable: false,
      },
    })
    return { success: false, notificationId, error: 'Recipient has no email address' }
  }
  const outcome = await attemptEmailDelivery(notification, notification.recipient.email)
  return toResult(notification.id, outcome)
}

/**
 * Sends a transactional email to a single recipient (P4-01 API, kept for account-activation
 * emails). Creates the notification row first, then attempts delivery.
 */
async function sendSingleRecipientEmail(
  options: Omit<SendEmailOptions, 'to'> & { to: string },
): Promise<SendEmailResult> {
  const {
    to,
    subject,
    html,
    recipientId,
    type,
    templateId,
    templateVersionId,
    variables,
    triggeredBy,
    notificationId,
    throwOnError,
  } = options

  let notification: ClaimableEmail | null
  if (notificationId) {
    notification = await prisma.notification.findUnique({
      where: { id: notificationId },
      select: { id: true, status: true, attemptCount: true, subject: true, body: true, externalId: true },
    })
    if (!notification) {
      const errorMsg = `Notification record ${notificationId} not found for retry.`
      if (throwOnError) throw new EmailDeliveryError('NOTIFICATION_NOT_FOUND', errorMsg)
      return { success: false, error: errorMsg }
    }
  } else {
    notification = await prisma.notification.create({
      data: {
        type,
        channel: NotificationChannel.EMAIL,
        status: NotificationStatus.PENDING,
        recipientId,
        subject,
        title: subject,
        body: html,
        templateId,
        templateVersionId,
        variables: variables ? (variables as Prisma.InputJsonValue) : undefined,
        triggeredBy,
      },
      select: { id: true, status: true, attemptCount: true, subject: true, body: true, externalId: true },
    })
  }

  const outcome = await attemptEmailDelivery(notification, to)
  return toResult(notification.id, outcome, throwOnError)
}

/**
 * Public single-recipient email entry point. A list of addresses is refused: one row must
 * represent one recipient (P4-02). Use `notify()` with recipient ids for several people.
 */
export const sendEmail = async (options: SendEmailOptions): Promise<SendEmailResult> => {
  const { to, ...rest } = options

  if (Array.isArray(to)) {
    if (to.length === 0) return { success: true, notificationIds: [] }
    if (to.length > 1) {
      const message = 'sendEmail sends to one recipient only; use notify() with recipient ids for several people.'
      if (rest.throwOnError) throw new EmailDeliveryError('MULTIPLE_RECIPIENTS_NOT_ALLOWED', message)
      return { success: false, error: message }
    }
    return sendSingleRecipientEmail({ ...rest, to: to[0] })
  }

  return sendSingleRecipientEmail({ ...rest, to })
}

/**
 * Retries an existing email notification with its stable idempotency key. A row that is already
 * SENT/DELIVERED/READ is not sent again.
 */
export const retryNotification = async (notificationId: string): Promise<SendEmailResult> => {
  return deliverEmailNotification(notificationId)
}
