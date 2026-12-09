import type { SocietySettingsMap } from '@/lib/services/society-settings.service'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'

/**
 * Society settings field registry (UF-05). Pure and client-safe.
 *
 * Every setting managed through **Admin Settings -> Society** is registered once in
 * `SOCIETY_SETTINGS_FIELDS`. Later steps (UF-09 `bankNamePolicy` & `mfaTrustedDeviceDays`,
 * UF-10 `showLegacyMembershipNumber`, etc.) append a single entry here; both the UI tab
 * and server validation read this registry automatically.
 */

export type SocietySettingKey = keyof SocietySettingsMap

/** Staff permissions that may view the Society tab (read-only); only the OWNER may change it. */
export const SOCIETY_SETTINGS_READ_PERMISSIONS: readonly AdminPermission[] = [
  AdminPermission.SOCIETY_SETTINGS_MANAGE,
  AdminPermission.STAFF_MANAGE,
]

/** True when this staff member may see the Society tab (OWNER, or a read permission above). */
export function canViewSocietySettings(
  role: UserRole | string | null | undefined,
  permissions: readonly AdminPermission[] | null | undefined,
): boolean {
  if (role === UserRole.OWNER) return true
  if (role !== UserRole.ADMIN) return false
  return (permissions ?? []).some((p) => SOCIETY_SETTINGS_READ_PERMISSIONS.includes(p))
}

export type SocietySettingSectionId =
  | 'enrolment'
  | 'banking'
  | 'security'
  | 'membership'
  | 'general'

export interface SocietySettingSectionMeta {
  id: SocietySettingSectionId
  title: string
  description: string
}

export const SOCIETY_SETTING_SECTIONS: readonly SocietySettingSectionMeta[] = [
  {
    id: 'enrolment',
    title: 'Staff enrolment on behalf',
    description:
      'Control whether authorised staff can enrol approved members in products on their behalf (OQ-23).',
  },
  {
    id: 'banking',
    title: 'Banking & verification',
    description: 'Rules for bank account resolution and account-name matching.',
  },
  {
    id: 'security',
    title: 'Security & authentication',
    description: 'Session and multi-factor authentication rules.',
  },
  {
    id: 'membership',
    title: 'Membership display',
    description: 'How member identifiers are shown on member screens.',
  },
  {
    id: 'general',
    title: 'General',
    description: 'Other cooperative-wide settings.',
  },
] as const

export interface SocietySettingSelectOption<V extends string = string> {
  value: V
  label: string
  description?: string
}

interface SocietySettingFieldBase<K extends SocietySettingKey> {
  key: K
  section: SocietySettingSectionId
  label: string
  description: string
  /** Optional helper text shown beneath the control. */
  note?: string
}

export interface SocietySettingBooleanField<
  K extends SocietySettingKey = SocietySettingKey,
> extends SocietySettingFieldBase<K> {
  type: 'boolean'
  defaultValue: boolean
  enabledLabel?: string
  disabledLabel?: string
}

export interface SocietySettingNumberField<
  K extends SocietySettingKey = SocietySettingKey,
> extends SocietySettingFieldBase<K> {
  type: 'number'
  defaultValue: number
  min?: number
  max?: number
  step?: number
  integer?: boolean
  unit?: string
}

export interface SocietySettingSelectField<
  K extends SocietySettingKey = SocietySettingKey,
> extends SocietySettingFieldBase<K> {
  type: 'select'
  defaultValue: string
  options: readonly SocietySettingSelectOption[]
}

export type SocietySettingField =
  | SocietySettingBooleanField
  | SocietySettingNumberField
  | SocietySettingSelectField

/**
 * Append-only list of settings displayed and editable in Admin Settings -> Society.
 */
export const SOCIETY_SETTINGS_FIELDS: readonly SocietySettingField[] = [
  // UF-05: staff enrol-on-behalf switches (OQ-23)
  {
    key: 'allowStaffEnrolSavings',
    type: 'boolean',
    section: 'enrolment',
    label: 'Allow staff to enrol members in savings plans',
    description:
      'When enabled, staff with the savings management permission can subscribe an approved member to a savings plan from the member profile. Plans still wait for the member’s first deposit receipt.',
    defaultValue: false,
    enabledLabel: 'Enabled',
    disabledLabel: 'Disabled',
  },
  {
    key: 'allowStaffEnrolEAjo',
    type: 'boolean',
    section: 'enrolment',
    label: 'Allow staff to file e-ajo applications on behalf of members',
    description:
      'When enabled, staff with the e-ajo management permission can file an e-ajo application for an approved member from the member profile. Guarantor consent and group approval still apply.',
    defaultValue: false,
    enabledLabel: 'Enabled',
    disabledLabel: 'Disabled',
  },
  // UF-10: old membership numbers (UF-07, owner decision 2026-12-08)
  {
    key: 'showLegacyMembershipNumber',
    type: 'boolean',
    section: 'membership',
    label: 'Show old membership numbers to members',
    description:
      'When on, a member who has an old membership number from the society’s earlier records sees it struck through next to the new number. When off, members see only the new number. Staff always see the old number on the member page and can still search by it.',
    note: 'Copying the membership number and the payment narration always use the new number.',
    defaultValue: true,
    enabledLabel: 'Shown',
    disabledLabel: 'Hidden',
  },
] as const

export type SocietySettingValue = boolean | number | string

const FIELD_BY_KEY = new Map<string, SocietySettingField>(
  SOCIETY_SETTINGS_FIELDS.map((field) => [field.key, field]),
)

export function getSocietySettingField(key: string): SocietySettingField | undefined {
  return FIELD_BY_KEY.get(key)
}

export type SocietySettingValidationResult =
  | { ok: true; value: SocietySettingValue }
  | { ok: false; error: string }

/**
 * Validates and normalises a candidate value against its field descriptor.
 * Used both on the client for inline feedback and on the server before persisting.
 */
export function validateSocietySettingValue(
  field: SocietySettingField,
  rawValue: unknown,
): SocietySettingValidationResult {
  switch (field.type) {
    case 'boolean': {
      if (typeof rawValue !== 'boolean') {
        return { ok: false, error: `${field.label} must be turned on or off.` }
      }
      return { ok: true, value: rawValue }
    }

    case 'number': {
      if (typeof rawValue === 'boolean' || rawValue === null || rawValue === undefined) {
        return { ok: false, error: `Enter a valid number for ${field.label}.` }
      }
      const trimmed = typeof rawValue === 'string' ? rawValue.trim() : rawValue
      if (trimmed === '') {
        return { ok: false, error: `Enter a valid number for ${field.label}.` }
      }
      const parsed = typeof trimmed === 'number' ? trimmed : Number(trimmed)
      if (!Number.isFinite(parsed)) {
        return { ok: false, error: `Enter a valid number for ${field.label}.` }
      }
      if (field.integer && !Number.isInteger(parsed)) {
        return { ok: false, error: `${field.label} must be a whole number.` }
      }
      if (field.min !== undefined && parsed < field.min) {
        return {
          ok: false,
          error: `${field.label} must be at least ${field.min}${field.unit ? ` ${field.unit}` : ''}.`,
        }
      }
      if (field.max !== undefined && parsed > field.max) {
        return {
          ok: false,
          error: `${field.label} must be at most ${field.max}${field.unit ? ` ${field.unit}` : ''}.`,
        }
      }
      return { ok: true, value: parsed }
    }

    case 'select': {
      if (typeof rawValue !== 'string') {
        return { ok: false, error: `Choose a valid option for ${field.label}.` }
      }
      const allowed = field.options.some((opt) => opt.value === rawValue)
      if (!allowed) {
        return { ok: false, error: `Choose a valid option for ${field.label}.` }
      }
      return { ok: true, value: rawValue }
    }
  }
}

export function formatSocietySettingValue(
  field: SocietySettingField,
  value: unknown,
): string {
  switch (field.type) {
    case 'boolean':
      return value ? (field.enabledLabel ?? 'Enabled') : (field.disabledLabel ?? 'Disabled')
    case 'number':
      return field.unit ? `${value} ${field.unit}` : String(value)
    case 'select': {
      const match = field.options.find((opt) => opt.value === value)
      return match ? match.label : String(value)
    }
  }
}

export interface GroupedSocietySettingSection {
  section: SocietySettingSectionMeta
  fields: readonly SocietySettingField[]
}

/**
 * Groups fields by section in `SOCIETY_SETTING_SECTIONS` order, omitting empty sections.
 */
export function groupSocietySettingFields(
  fields: readonly SocietySettingField[] = SOCIETY_SETTINGS_FIELDS,
): GroupedSocietySettingSection[] {
  const buckets = new Map<SocietySettingSectionId, SocietySettingField[]>()
  for (const field of fields) {
    const list = buckets.get(field.section) ?? []
    list.push(field)
    buckets.set(field.section, list)
  }

  const grouped: GroupedSocietySettingSection[] = []
  for (const section of SOCIETY_SETTING_SECTIONS) {
    const sectionFields = buckets.get(section.id)
    if (sectionFields && sectionFields.length > 0) {
      grouped.push({ section, fields: sectionFields })
    }
  }
  return grouped
}
