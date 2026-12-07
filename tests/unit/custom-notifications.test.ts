import { describe, expect, it } from 'vitest'
import {
  AdminPermission,
  NotificationAudienceType,
  NotificationChannel,
  UserRole,
} from '@/generated/prisma/enums'
import {
  LARGE_SEND_THRESHOLD,
  campaignDedupeKey,
  chunkArray,
  deserializeAudienceSpec,
  isAllowedMemberLinkPath,
  normalizeAudienceSpec,
  normalizeCampaignChannels,
  normalizeEventDedupeKey,
  requiresLargeSendConfirmation,
  serializeAudienceParams,
  validateScheduleTime,
} from '@/features/notification/campaigns/rules'
import {
  canAccessAdminNavSection,
  resolveRequiredPermissionsForAdminPath,
} from '@/lib/authz/permissions'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'

describe('P4-05 custom and bulk notification domain rules', () => {
  it('accepts only defined audience filters and rejects arbitrary keys or SQL', () => {
    expect(
      normalizeAudienceSpec({
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: [U1, U2, U1],
      }),
    ).toEqual({
      type: NotificationAudienceType.SPECIFIC_MEMBERS,
      memberIds: [U1, U2],
    })

    expect(normalizeAudienceSpec({ type: NotificationAudienceType.ALL_ACTIVE_MEMBERS })).toEqual({
      type: NotificationAudienceType.ALL_ACTIVE_MEMBERS,
    })

    expect(
      normalizeAudienceSpec({
        type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
        eajoGroupId: U1,
      }),
    ).toEqual({
      type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
      eajoGroupId: U1,
    })

    // Rejects arbitrary filter JSON / SQL injection attempts
    expect(() =>
      normalizeAudienceSpec({
        type: NotificationAudienceType.ALL_ACTIVE_MEMBERS,
        where: '1=1; DROP TABLE users;',
      }),
    ).toThrow()

    expect(() =>
      normalizeAudienceSpec({
        type: 'RAW_SQL',
        sql: 'SELECT id FROM users',
      }),
    ).toThrow()

    // Rejects empty or non-UUID specific member list
    expect(() =>
      normalizeAudienceSpec({
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: [],
      }),
    ).toThrow()

    expect(() =>
      normalizeAudienceSpec({
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: ['not-a-uuid'],
      }),
    ).toThrow()
  })

  it('serializes and deserializes audience specs cleanly', () => {
    const spec = normalizeAudienceSpec({
      type: NotificationAudienceType.SPECIFIC_MEMBERS,
      memberIds: [U1, U2],
    })
    const serialized = serializeAudienceParams(spec)
    expect(deserializeAudienceSpec(spec.type, serialized)).toEqual(spec)

    const eajo = normalizeAudienceSpec({
      type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
      eajoGroupId: U1,
    })
    expect(deserializeAudienceSpec(eajo.type, serializeAudienceParams(eajo))).toEqual(eajo)
  })

  it('requires explicit confirmation for broad audiences and large sends', () => {
    expect(requiresLargeSendConfirmation(NotificationAudienceType.ALL_ACTIVE_MEMBERS, 1)).toBe(true)
    expect(requiresLargeSendConfirmation(NotificationAudienceType.APPROVED_MEMBERS, 2)).toBe(true)
    expect(
      requiresLargeSendConfirmation(NotificationAudienceType.SPECIFIC_MEMBERS, LARGE_SEND_THRESHOLD),
    ).toBe(true)
    expect(
      requiresLargeSendConfirmation(NotificationAudienceType.SPECIFIC_MEMBERS, LARGE_SEND_THRESHOLD - 1),
    ).toBe(false)
    expect(requiresLargeSendConfirmation(NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS, 3)).toBe(false)
  })

  it('validates channels, link allowlist, dedupe keys and schedule timestamps', () => {
    expect(normalizeCampaignChannels([NotificationChannel.IN_APP, NotificationChannel.EMAIL, NotificationChannel.IN_APP])).toEqual([
      NotificationChannel.IN_APP,
      NotificationChannel.EMAIL,
    ])
    expect(() => normalizeCampaignChannels([])).toThrow()
    expect(() => normalizeCampaignChannels([NotificationChannel.SMS])).toThrow()

    expect(isAllowedMemberLinkPath(null)).toBe(true)
    expect(isAllowedMemberLinkPath('')).toBe(true)
    expect(isAllowedMemberLinkPath('loans')).toBe(true)
    expect(isAllowedMemberLinkPath('https://evil.example')).toBe(false)
    expect(isAllowedMemberLinkPath('//evil.example')).toBe(false)
    expect(isAllowedMemberLinkPath('/admin/settings')).toBe(false)

    expect(campaignDedupeKey('camp-1')).toBe('campaign:camp-1')
    expect(campaignDedupeKey('camp-1', 'agm-2026')).toBe('campaign-event:agm-2026')
    expect(normalizeEventDedupeKey('  policy-update:123  ')).toBe('policy-update:123')
    expect(normalizeEventDedupeKey('   ')).toBeNull()
    expect(() => normalizeEventDedupeKey('bad key with spaces!')).toThrow()

    const now = new Date('2026-12-07T12:00:00Z')
    expect(validateScheduleTime(new Date('2026-12-07T11:59:59Z'), now).ok).toBe(false)
    expect(validateScheduleTime(new Date('2026-12-07T12:00:00Z'), now).ok).toBe(false)
    expect(validateScheduleTime(new Date('2026-12-07T12:05:00Z'), now).ok).toBe(true)
    expect(validateScheduleTime(new Date('2028-12-07T12:00:00Z'), now).ok).toBe(false)
  })

  it('chunks arrays into deterministic batches', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunkArray([], 10)).toEqual([])
  })

  it('gates broadcasts route and sidebar section with NOTIFICATIONS_MANAGE', () => {
    expect(resolveRequiredPermissionsForAdminPath('/admin/notifications/broadcasts')).toEqual([
      AdminPermission.NOTIFICATIONS_MANAGE,
    ])
    expect(resolveRequiredPermissionsForAdminPath('/admin/notifications/broadcasts/123')).toEqual([
      AdminPermission.NOTIFICATIONS_MANAGE,
    ])
    expect(
      canAccessAdminNavSection(UserRole.ADMIN, [AdminPermission.NOTIFICATIONS_MANAGE], 'broadcasts'),
    ).toBe(true)
    expect(canAccessAdminNavSection(UserRole.ADMIN, [AdminPermission.LOANS_READ], 'broadcasts')).toBe(false)
  })
})
