export { sendEmail, retryNotification, deliverEmailNotification } from './channels/email.channel'
export {
  countUnreadInApp,
  listInAppNotifications,
  markInAppNotificationRead,
  markAllInAppNotificationsRead,
} from './channels/in-app.channel'
export type { InAppNotificationItem } from './channels/in-app.channel'
export {
  enqueueNotifications,
  enqueueNotificationsSafely,
  notify,
  dispatchNotificationEmails,
  runNotificationDispatchJob,
  scheduleEmailDispatch,
} from './notification.service'
export { getStaffRecipientIds } from './recipients'
export { sendAccountEmail } from './templates/template.service'
export { NOTIFICATION_CATALOGUE, getCatalogueEntry } from './catalogue'
export type { NotificationAudience, NotificationCatalogueEntry } from './catalogue'
export { EmailDeliveryError } from './errors'
export {
  resend,
  getResendClient,
  setResendClient,
  getEmailFrom,
  getEmailReplyTo,
  redactErrorMessage,
} from './providers/resend.provider'
export type {
  SendEmailOptions,
  SendEmailResult,
  TemplateVariables,
  NotificationInput,
  NotificationLink,
  EnqueueResult,
  NotificationDb,
} from './types'
