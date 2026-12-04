/**
 * Template variables (P4-03). Every template kind has an explicit allowlist; a template may only
 * reference these names and senders may only pass these keys (`INVALID_TEMPLATE_VARIABLE`).
 * Values are always escaped when rendered. Pure module: no database access (client-safe).
 */
import { NotificationChannel, NotificationEventType } from '@/generated/prisma/enums'
import { NOTIFICATION_CATALOGUE } from '../catalogue'

export type TemplateVariableKind = 'text' | 'multiline' | 'url'

export interface TemplateVariableSpec {
  key: string
  label: string
  kind: TemplateVariableKind
  /** Shown in the editor's preview instead of live member data. */
  sample: string
  /** The template must use this variable (e.g. the set-password link). */
  requiredInTemplate?: boolean
  /** Never stored in the notification's variable snapshot (e.g. links carrying a token). */
  sensitive?: boolean
}

export const VARIABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/

/** Variables every catalogue notification provides (see `enqueueNotifications`). */
export const BASE_VARIABLES: readonly TemplateVariableSpec[] = [
  { key: 'recipientName', label: 'Recipient name', kind: 'text', sample: 'Adaeze Okafor' },
  { key: 'title', label: 'Headline', kind: 'text', sample: 'Payment confirmed' },
  {
    key: 'message',
    label: 'Message (the facts of the event)',
    kind: 'multiline',
    sample: 'We confirmed your payment of ₦25,000.00 (paid on 2 Dec 2026).\n\nReference: PAY-000123.',
    requiredInTemplate: true,
  },
  { key: 'actionUrl', label: 'Link to open the item in the app', kind: 'url', sample: 'https://app.example.test/dashboard' },
  { key: 'eventLabel', label: 'Category (e.g. Payment, Loan)', kind: 'text', sample: 'Payment' },
  {
    key: 'inAppNotice',
    label: '"Also under Notifications" hint (empty for email-only events)',
    kind: 'text',
    sample: 'You can also see this message under Notifications when you sign in.',
  },
  { key: 'appUrl', label: 'App address', kind: 'url', sample: 'https://app.example.test' },
]

/**
 * Extra variables for particular catalogue events. Only events whose senders pass these keys in
 * `NotificationInput.variables` may list them here (a template using a missing value renders it empty).
 */
export const EVENT_EXTRA_VARIABLES: Partial<Record<NotificationEventType, readonly TemplateVariableSpec[]>> = {}

/**
 * Account emails sent directly to one person (membership decisions, account activation). They are
 * system templates addressed by key, not by event assignment.
 */
export const ACCOUNT_EMAIL_KEYS = [
  'member-application-received',
  'membership-approved',
  'membership-rejected',
  'member-account-created',
  'staff-account-created',
] as const
export type AccountEmailKey = (typeof ACCOUNT_EMAIL_KEYS)[number]

const APP_URL: TemplateVariableSpec = { key: 'appUrl', label: 'App address', kind: 'url', sample: 'https://app.example.test' }
const SET_PASSWORD_URL: TemplateVariableSpec = {
  key: 'setPasswordUrl',
  label: 'Set-password link (expires in 24 hours)',
  kind: 'url',
  sample: 'https://app.example.test/set-password?token=sample',
  requiredInTemplate: true,
  sensitive: true,
}

export const ACCOUNT_EMAIL_VARIABLES: Record<AccountEmailKey, readonly TemplateVariableSpec[]> = {
  'member-application-received': [
    { key: 'memberName', label: 'Applicant name', kind: 'text', sample: 'Adaeze Okafor' },
    { key: 'applicationDate', label: 'Application date', kind: 'text', sample: 'December 3, 2026' },
    APP_URL,
  ],
  'membership-approved': [
    { key: 'memberName', label: 'Member name', kind: 'text', sample: 'Adaeze Okafor' },
    { key: 'email', label: 'Sign-in email', kind: 'text', sample: 'adaeze@example.test' },
    { key: 'membershipNumber', label: 'Membership number', kind: 'text', sample: 'CK-0042', requiredInTemplate: true },
    { key: 'tier', label: 'Membership tier', kind: 'text', sample: 'MEMBER' },
    SET_PASSWORD_URL,
    APP_URL,
  ],
  'membership-rejected': [
    { key: 'memberName', label: 'Applicant name', kind: 'text', sample: 'Adaeze Okafor' },
    { key: 'reason', label: 'Reason given by staff', kind: 'multiline', sample: 'The passport photo was not clear.', requiredInTemplate: true },
    { key: 'supportUrl', label: 'Support page link', kind: 'url', sample: 'https://app.example.test/support' },
    { key: 'reviewUrl', label: 'Application review link', kind: 'url', sample: 'https://app.example.test/membership/review' },
    APP_URL,
  ],
  'member-account-created': [
    { key: 'memberName', label: 'Member name', kind: 'text', sample: 'Adaeze Okafor' },
    SET_PASSWORD_URL,
    APP_URL,
  ],
  'staff-account-created': [
    { key: 'staffName', label: 'Staff member name', kind: 'text', sample: 'Tunde Bakare' },
    SET_PASSWORD_URL,
    APP_URL,
  ],
}

/** What a template is for: a catalogue event, an account email, or general (base variables only). */
export type TemplateScope =
  | { kind: 'event'; event: NotificationEventType }
  | { kind: 'account'; key: AccountEmailKey }
  | { kind: 'general' }

export function isAccountEmailKey(value: string | null | undefined): value is AccountEmailKey {
  return !!value && (ACCOUNT_EMAIL_KEYS as readonly string[]).includes(value)
}

export function scopeOf(template: { systemKey?: string | null; eventType?: NotificationEventType | null }): TemplateScope {
  if (isAccountEmailKey(template.systemKey)) return { kind: 'account', key: template.systemKey }
  if (template.eventType) return { kind: 'event', event: template.eventType }
  return { kind: 'general' }
}

export function getVariableSpecs(scope: TemplateScope): readonly TemplateVariableSpec[] {
  if (scope.kind === 'account') return ACCOUNT_EMAIL_VARIABLES[scope.key]
  if (scope.kind === 'event') return [...BASE_VARIABLES, ...(EVENT_EXTRA_VARIABLES[scope.event] ?? [])]
  return BASE_VARIABLES
}

export function getAllowedVariableNames(scope: TemplateScope): Set<string> {
  return new Set(getVariableSpecs(scope).map((v) => v.key))
}

export function getSampleVariables(scope: TemplateScope): Record<string, string> {
  return Object.fromEntries(getVariableSpecs(scope).map((v) => [v.key, v.sample]))
}

/**
 * Catalogue events whose emails can use an assigned template: those that may be delivered by
 * email through the outbox. Membership approval/rejection, password and CUSTOM emails are account
 * emails (sent directly), so they are not assignable.
 */
const NOT_ASSIGNABLE: ReadonlySet<NotificationEventType> = new Set([
  NotificationEventType.MEMBERSHIP_APPROVED,
  NotificationEventType.MEMBERSHIP_REJECTED,
  NotificationEventType.PASSWORD_SET,
  NotificationEventType.CUSTOM,
])

export function isAssignableEvent(event: NotificationEventType): boolean {
  if (NOT_ASSIGNABLE.has(event)) return false
  return NOTIFICATION_CATALOGUE[event].channels.includes(NotificationChannel.EMAIL)
}

export function listAssignableEvents(): NotificationEventType[] {
  return (Object.keys(NOTIFICATION_CATALOGUE) as NotificationEventType[]).filter(isAssignableEvent)
}

/** Thrown for a variable outside the allowlist (render or save). */
export class TemplateVariableError extends Error {
  readonly code = 'INVALID_TEMPLATE_VARIABLE'
  constructor(readonly variable: string) {
    super(`Unsupported variable: ${variable}`)
  }
}

/**
 * Senders may pass only allowlisted keys with string values; never arbitrary server objects.
 */
export function assertAllowedVariables(scope: TemplateScope, variables: Record<string, unknown>): Record<string, string> {
  const allowed = getAllowedVariableNames(scope)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(variables)) {
    if (!allowed.has(key)) throw new TemplateVariableError(key)
    if (value === null || value === undefined) continue
    if (typeof value !== 'string') throw new TemplateVariableError(key)
    out[key] = value
  }
  return out
}

/** The variable snapshot stored on the notification row: sensitive values removed. */
export function redactSensitiveVariables(scope: TemplateScope, variables: Record<string, string>): Record<string, string> {
  const sensitive = new Set(getVariableSpecs(scope).filter((v) => v.sensitive).map((v) => v.key))
  return Object.fromEntries(Object.entries(variables).map(([k, v]) => [k, sensitive.has(k) ? '[REDACTED]' : v]))
}

/** "PAYMENT_CONFIRMED" → "Payment confirmed" (labels in the template editor). */
export function eventDisplayName(event: NotificationEventType): string {
  const words = event.toLowerCase().split('_')
  const text = words.join(' ').replace(/\beajo\b/g, 'e-ajo').replace(/\bmfa\b/g, 'MFA')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function scopeDisplayName(scope: TemplateScope): string {
  if (scope.kind === 'event') return eventDisplayName(scope.event)
  if (scope.kind === 'account') return 'Account email'
  return 'General (any event)'
}
