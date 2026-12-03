/**
 * Notification email dispatch (P4-02). Sends PENDING email notifications and retries failed ones
 * after their back-off (5, 10, 20, 40 minutes; at most 5 attempts). Idempotent: each row is
 * claimed before sending and the provider idempotency key is stable. P4-04 registers it to run
 * every few minutes; it takes `{ now }`.
 */
export { runNotificationDispatchJob } from '@/features/notification/notification.service'
