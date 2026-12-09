import { describe, it, expect } from 'vitest'
import {
  SOCIETY_SETTINGS_FIELDS,
  getSocietySettingField,
  validateSocietySettingValue,
  formatSocietySettingValue,
  groupSocietySettingFields,
  canViewSocietySettings,
  SOCIETY_SETTING_SECTIONS,
  type SocietySettingBooleanField,
  type SocietySettingNumberField,
  type SocietySettingSelectField,
} from '@/lib/domain/society-settings-fields'
import { AdminPermission } from '@/generated/prisma/enums'
import { DEFAULT_SOCIETY_SETTINGS } from '@/lib/services/society-settings.service'

describe('society-settings-fields registry (UF-05)', () => {
  it('registers allowStaffEnrolSavings and allowStaffEnrolEAjo with false defaults matching DEFAULT_SOCIETY_SETTINGS', () => {
    const savings = getSocietySettingField('allowStaffEnrolSavings')
    const eajo = getSocietySettingField('allowStaffEnrolEAjo')

    expect(savings).toBeDefined()
    expect(savings?.type).toBe('boolean')
    expect(savings?.defaultValue).toBe(false)
    expect(DEFAULT_SOCIETY_SETTINGS.allowStaffEnrolSavings).toBe(false)

    expect(eajo).toBeDefined()
    expect(eajo?.type).toBe('boolean')
    expect(eajo?.defaultValue).toBe(false)
    expect(DEFAULT_SOCIETY_SETTINGS.allowStaffEnrolEAjo).toBe(false)
  })

  it('has unique keys and every defaultValue matches DEFAULT_SOCIETY_SETTINGS', () => {
    const keys = SOCIETY_SETTINGS_FIELDS.map((f) => f.key)
    expect(new Set(keys).size).toBe(keys.length)

    for (const field of SOCIETY_SETTINGS_FIELDS) {
      expect(field.key in DEFAULT_SOCIETY_SETTINGS).toBe(true)
      expect(field.defaultValue).toBe(DEFAULT_SOCIETY_SETTINGS[field.key])
    }
  })

  it('returns undefined for unknown or unmanaged keys', () => {
    expect(getSocietySettingField('nonExistentKey')).toBeUndefined()
    expect(getSocietySettingField('')).toBeUndefined()
  })

  it('validates boolean fields strictly without truthy coercion', () => {
    const field: SocietySettingBooleanField = {
      key: 'allowStaffEnrolSavings',
      type: 'boolean',
      section: 'enrolment',
      label: 'Allow staff savings enrolment',
      description: 'Test',
      defaultValue: false,
    }

    expect(validateSocietySettingValue(field, true)).toEqual({ ok: true, value: true })
    expect(validateSocietySettingValue(field, false)).toEqual({ ok: true, value: false })
    expect(validateSocietySettingValue(field, 'true').ok).toBe(false)
    expect(validateSocietySettingValue(field, 'false').ok).toBe(false)
    expect(validateSocietySettingValue(field, 1).ok).toBe(false)
    expect(validateSocietySettingValue(field, null).ok).toBe(false)
  })

  it('validates number fields with min/max/integer rules (ready for UF-09 mfaTrustedDeviceDays)', () => {
    const field: SocietySettingNumberField = {
      key: 'mfaTrustedDeviceDays',
      type: 'number',
      section: 'security',
      label: 'Trusted device duration',
      description: 'Test',
      defaultValue: 7,
      min: 0,
      max: 30,
      integer: true,
      unit: 'days',
    }

    expect(validateSocietySettingValue(field, 0)).toEqual({ ok: true, value: 0 })
    expect(validateSocietySettingValue(field, 7)).toEqual({ ok: true, value: 7 })
    expect(validateSocietySettingValue(field, '30')).toEqual({ ok: true, value: 30 })
    expect(validateSocietySettingValue(field, -1).ok).toBe(false)
    expect(validateSocietySettingValue(field, 31).ok).toBe(false)
    expect(validateSocietySettingValue(field, 7.5).ok).toBe(false)
    expect(validateSocietySettingValue(field, '').ok).toBe(false)
    expect(validateSocietySettingValue(field, 'abc').ok).toBe(false)
    expect(validateSocietySettingValue(field, true).ok).toBe(false)
    expect(validateSocietySettingValue(field, Number.NaN).ok).toBe(false)
    expect(validateSocietySettingValue(field, Number.POSITIVE_INFINITY).ok).toBe(false)
  })

  it('validates select fields against allowed options (ready for UF-09 bankNamePolicy)', () => {
    const field: SocietySettingSelectField = {
      key: 'ownSavingsLienMode',
      type: 'select',
      section: 'general',
      label: 'Savings lien mode',
      description: 'Test',
      defaultValue: 'FULL',
      options: [
        { value: 'FULL', label: 'Full plan' },
        { value: 'REQUIRED_PORTION', label: 'Required portion' },
      ],
    }

    expect(validateSocietySettingValue(field, 'FULL')).toEqual({ ok: true, value: 'FULL' })
    expect(validateSocietySettingValue(field, 'REQUIRED_PORTION')).toEqual({
      ok: true,
      value: 'REQUIRED_PORTION',
    })
    expect(validateSocietySettingValue(field, 'INVALID').ok).toBe(false)
    expect(validateSocietySettingValue(field, 123).ok).toBe(false)
    expect(formatSocietySettingValue(field, 'REQUIRED_PORTION')).toBe('Required portion')
  })

  it('groups fields by section order and omits empty sections', () => {
    const grouped = groupSocietySettingFields(SOCIETY_SETTINGS_FIELDS)
    // Later steps append fields (UF-09, UF-10), so check order and grouping, not a fixed count.
    expect(grouped.map((g) => g.section.id)).toEqual(
      SOCIETY_SETTING_SECTIONS.map((s) => s.id).filter((id) => SOCIETY_SETTINGS_FIELDS.some((f) => f.section === id)),
    )
    expect(grouped.every((g) => g.fields.length > 0)).toBe(true)
    expect(grouped[0]?.section.id).toBe('enrolment')
    expect(grouped[0]?.fields.map((f) => f.key)).toEqual([
      'allowStaffEnrolSavings',
      'allowStaffEnrolEAjo',
    ])
    const keysIn = (id: string) => grouped.find((g) => g.section.id === id)?.fields.map((f) => f.key)
    // UF-09
    expect(keysIn('banking')).toEqual(['bankNamePolicy'])
    expect(keysIn('security')).toEqual(['mfaTrustedDeviceDays'])
    // UF-10
    expect(keysIn('membership')).toEqual(['showLegacyMembershipNumber'])
    expect(grouped.map((g) => g.section.id)).toEqual(['enrolment', 'banking', 'security', 'membership'])
  })
  it('shows the Society tab to the OWNER and to staff with a society-settings read permission only', () => {
    expect(canViewSocietySettings('OWNER', [])).toBe(true)
    expect(canViewSocietySettings('ADMIN', [AdminPermission.SOCIETY_SETTINGS_MANAGE])).toBe(true)
    expect(canViewSocietySettings('ADMIN', [AdminPermission.STAFF_MANAGE])).toBe(true)
    expect(canViewSocietySettings('ADMIN', [AdminPermission.NOTIFICATIONS_MANAGE])).toBe(false)
    expect(canViewSocietySettings('ADMIN', null)).toBe(false)
    expect(canViewSocietySettings('USER', [AdminPermission.STAFF_MANAGE])).toBe(false)
  })
})
