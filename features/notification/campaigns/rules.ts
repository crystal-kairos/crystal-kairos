/**
 * Pure domain rules for custom and bulk notifications (P4-05).
 * Client-safe: no Prisma or Node imports, so both UI components and unit tests can import directly.
 */
import { z } from 'zod'
import {
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationChannel,
} from '@/generated/prisma/enums'

/**
 * Any send reaching at least this many recipients — or targeting ALL_ACTIVE_MEMBERS / APPROVED_MEMBERS
 * regardless of current count — requires explicit confirmation (and matching recipient count) on the server.
 */
export const LARGE_SEND_THRESHOLD = 10

export const MAX_SPECIFIC_MEMBER_IDS = 500
export const MAX_SCHEDULE_HORIZON_DAYS = 365
export const CAMPAIGN_BATCH_SIZE = 100
export const PREVIEW_SAMPLE_SIZE = 10

export const CAMPAIGN_LIMITS = {
  titleMin: 3,
  titleMax: 200,
  messageMin: 5,
  messageMax: 4000,
  cancellationReasonMax: 500,
  eventDedupeKeyMax: 120,
} as const

export const EVENT_DEDUPE_KEY_PATTERN = /^[a-zA-Z0-9:._-]{3,120}$/

export interface AudienceOption {
  type: NotificationAudienceType
  label: string
  description: string
  alwaysRequiresConfirmation: boolean
}

export const AUDIENCE_OPTIONS: readonly AudienceOption[] = [
  {
    type: NotificationAudienceType.SPECIFIC_MEMBERS,
    label: 'Specific members',
    description: 'Send only to the active members you choose below.',
    alwaysRequiresConfirmation: false,
  },
  {
    type: NotificationAudienceType.APPROVED_MEMBERS,
    label: 'Approved members',
    description: 'Every active member with an approved cooperative membership.',
    alwaysRequiresConfirmation: true,
  },
  {
    type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
    label: 'Active e-ajo participants',
    description: 'Active members currently participating in an active e-ajo group (all groups or one selected group).',
    alwaysRequiresConfirmation: false,
  },
  {
    type: NotificationAudienceType.MEMBERS_WITH_DUE_OBLIGATIONS,
    label: 'Members with due obligations',
    description:
      'Active members with an unpaid loan repayment, e-ajo contribution or regular savings deposit due on or before today (excluding items with a receipt under review).',
    alwaysRequiresConfirmation: false,
  },
  {
    type: NotificationAudienceType.ALL_ACTIVE_MEMBERS,
    label: 'All active members',
    description: 'Every active member account (staff accounts are never included).',
    alwaysRequiresConfirmation: true,
  },
] as const

export interface MemberLinkOption {
  value: string
  label: string
}

/** Allowlisted relative member dashboard destinations (prevents arbitrary/external URLs). */
export const ALLOWED_MEMBER_LINKS: readonly MemberLinkOption[] = [
  { value: '', label: 'Member dashboard home' },
  { value: 'loans', label: 'Loans page' },
  { value: 'savings', label: 'Savings page' },
  { value: 'eajo', label: 'E-ajo page' },
  { value: 'wallet', label: 'Wallet page' },
  { value: 'guarantees', label: 'Guarantees page' },
  { value: 'notifications', label: 'Notifications page' },
] as const

const ALLOWED_LINK_SET = new Set<string>(ALLOWED_MEMBER_LINKS.map((l) => l.value))

export function isAllowedMemberLinkPath(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return true
  return ALLOWED_LINK_SET.has(value)
}

export const CAMPAIGN_CATEGORY_OPTIONS: ReadonlyArray<{
  value: NotificationCampaignCategory
  label: string
  description: string
}> = [
  {
    value: NotificationCampaignCategory.ANNOUNCEMENT,
    label: 'Announcement',
    description: 'General cooperative news, reminders or event notices.',
  },
  {
    value: NotificationCampaignCategory.ESSENTIAL,
    label: 'Essential financial / security notice',
    description: 'Critical operational, policy or account-security notice.',
  },
]

const uuidSchema = z.string().uuid()

/** Strict discriminated audience schema — never accepts arbitrary SQL or unknown filter keys. */
export const audienceSpecSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal(NotificationAudienceType.SPECIFIC_MEMBERS),
      memberIds: z
        .array(uuidSchema)
        .min(1, 'Select at least one member.')
        .max(MAX_SPECIFIC_MEMBER_IDS, `Select at most ${MAX_SPECIFIC_MEMBER_IDS} members per message.`),
    })
    .strict(),
  z.object({ type: z.literal(NotificationAudienceType.APPROVED_MEMBERS) }).strict(),
  z
    .object({
      type: z.literal(NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS),
      eajoGroupId: uuidSchema.nullable().optional(),
    })
    .strict(),
  z.object({ type: z.literal(NotificationAudienceType.MEMBERS_WITH_DUE_OBLIGATIONS) }).strict(),
  z.object({ type: z.literal(NotificationAudienceType.ALL_ACTIVE_MEMBERS) }).strict(),
])

export type AudienceSpec = z.infer<typeof audienceSpecSchema>

export function normalizeAudienceSpec(input: unknown): AudienceSpec {
  const parsed = audienceSpecSchema.parse(input)
  if (parsed.type === NotificationAudienceType.SPECIFIC_MEMBERS) {
    return {
      type: NotificationAudienceType.SPECIFIC_MEMBERS,
      memberIds: [...new Set(parsed.memberIds)],
    }
  }
  if (parsed.type === NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS) {
    return {
      type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
      eajoGroupId: parsed.eajoGroupId ?? null,
    }
  }
  return parsed
}

export function serializeAudienceParams(spec: AudienceSpec): Record<string, unknown> {
  if (spec.type === NotificationAudienceType.SPECIFIC_MEMBERS) {
    return { memberIds: spec.memberIds }
  }
  if (spec.type === NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS && spec.eajoGroupId) {
    return { eajoGroupId: spec.eajoGroupId }
  }
  return {}
}

export function deserializeAudienceSpec(type: NotificationAudienceType, params: unknown): AudienceSpec {
  const obj = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {}
  if (type === NotificationAudienceType.SPECIFIC_MEMBERS) {
    return normalizeAudienceSpec({ type, memberIds: Array.isArray(obj.memberIds) ? obj.memberIds : [] })
  }
  if (type === NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS) {
    return normalizeAudienceSpec({
      type,
      eajoGroupId: typeof obj.eajoGroupId === 'string' ? obj.eajoGroupId : null,
    })
  }
  return normalizeAudienceSpec({ type })
}

export function audienceLabel(type: NotificationAudienceType): string {
  return AUDIENCE_OPTIONS.find((o) => o.type === type)?.label ?? type
}

/** Whether sending/scheduling requires explicit confirmation (large or broad member audience). */
export function requiresLargeSendConfirmation(
  audienceType: NotificationAudienceType,
  recipientCount: number,
): boolean {
  if (
    audienceType === NotificationAudienceType.ALL_ACTIVE_MEMBERS ||
    audienceType === NotificationAudienceType.APPROVED_MEMBERS
  ) {
    return true
  }
  return recipientCount >= LARGE_SEND_THRESHOLD
}

/** Normalises and validates delivery channels (only IN_APP and/or EMAIL, at least one). */
export function normalizeCampaignChannels(channels: readonly NotificationChannel[]): NotificationChannel[] {
  const unique = [...new Set(channels)]
  const allowed = unique.filter(
    (c) => c === NotificationChannel.IN_APP || c === NotificationChannel.EMAIL,
  )
  if (allowed.length === 0 || allowed.length !== unique.length) {
    throw new Error('Choose at least one valid channel (In-app and/or Email).')
  }
  return allowed
}

/**
 * Computes the per-recipient notification deduplication key.
 * - With `eventDedupeKey`, repeated campaigns for the same underlying event never notify the same member twice.
 * - Otherwise, keyed by `campaignId` so retries/re-runs of the same campaign are idempotent.
 */
export function campaignDedupeKey(campaignId: string, eventDedupeKey?: string | null): string {
  const clean = eventDedupeKey?.trim()
  if (clean) return `campaign-event:${clean}`
  return `campaign:${campaignId}`
}

export function normalizeEventDedupeKey(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return null
  if (!EVENT_DEDUPE_KEY_PATTERN.test(trimmed)) {
    throw new Error(
      'Event key must be 3–120 characters using only letters, numbers, colons, dots, underscores or hyphens.',
    )
  }
  return trimmed
}

/** Validates that a scheduled send time is strictly in the future and within the max horizon. */
export function validateScheduleTime(
  scheduledFor: Date,
  now: Date = new Date(),
): { ok: true } | { ok: false; error: string } {
  if (!(scheduledFor instanceof Date) || Number.isNaN(scheduledFor.getTime())) {
    return { ok: false, error: 'Enter a valid scheduled date and time.' }
  }
  if (scheduledFor.getTime() <= now.getTime()) {
    return { ok: false, error: 'Scheduled time must be in the future.' }
  }
  const maxMs = now.getTime() + MAX_SCHEDULE_HORIZON_DAYS * 86_400_000
  if (scheduledFor.getTime() > maxMs) {
    return { ok: false, error: `Scheduled time cannot be more than ${MAX_SCHEDULE_HORIZON_DAYS} days ahead.` }
  }
  return { ok: true }
}

/** Splits an array into fixed-size chunks for bounded bulk enqueueing. */
export function chunkArray<T>(items: readonly T[], size: number = CAMPAIGN_BATCH_SIZE): T[][] {
  const chunkSize = Math.max(1, Math.floor(size))
  const out: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    out.push(items.slice(i, i + chunkSize))
  }
  return out
}
