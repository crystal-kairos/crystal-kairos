import { describe, it, expect, vi } from 'vitest'
import {
  formatMembershipNumber,
  parseMembershipNumber,
  getNextMembershipNumber,
  assignMembershipNumberWithRetry,
} from '@/lib/membership-number'
import {
  MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH,
  normaliseLegacyMembershipNumber,
  validateLegacyMembershipNumber,
} from '@/lib/domain/membership-number'

describe('Membership number generator (PR P1-08)', () => {
  it('formats numeric sequences as 6-digit padded strings with CK- prefix', () => {
    expect(formatMembershipNumber(1)).toBe('CK-000001')
    expect(formatMembershipNumber(42)).toBe('CK-000042')
    expect(formatMembershipNumber(999999)).toBe('CK-999999')
    expect(formatMembershipNumber(0)).toBe('CK-000001')
    expect(formatMembershipNumber(-5)).toBe('CK-000001')
  })

  it('parses valid CK- numbers and returns null for invalid formats', () => {
    expect(parseMembershipNumber('CK-000001')).toBe(1)
    expect(parseMembershipNumber('CK-000123')).toBe(123)
    expect(parseMembershipNumber('CK-999999')).toBe(999999)
    expect(parseMembershipNumber('CRK-ABC-123')).toBeNull()
    expect(parseMembershipNumber('INVALID')).toBeNull()
  })

  it('computes next membership number from DB state', async () => {
    const mockDbEmpty = {
      membership: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as Parameters<typeof getNextMembershipNumber>[0]

    const next1 = await getNextMembershipNumber(mockDbEmpty)
    expect(next1).toBe('CK-000001')

    const mockDbWithExisting = {
      membership: {
        findFirst: vi.fn().mockResolvedValue({
          membershipNumber: 'CK-000042',
        }),
      },
    } as unknown as Parameters<typeof getNextMembershipNumber>[0]

    const next2 = await getNextMembershipNumber(mockDbWithExisting)
    expect(next2).toBe('CK-000043')
  })

  it('retries with the next sequence number on collision', async () => {
    const mockDb = {
      membership: {
        findFirst: vi.fn().mockResolvedValue({
          membershipNumber: 'CK-000010',
        }),
      },
    } as unknown as Parameters<typeof assignMembershipNumberWithRetry>[1]

    let callCount = 0
    const attemptTracker: string[] = []

    const { membershipNumber, result } = await assignMembershipNumberWithRetry(
      async (candidate) => {
        callCount++
        attemptTracker.push(candidate)
        if (callCount < 3) {
          // Simulate unique collision error (Prisma code P2002)
          const err = new Error(
            'Unique constraint failed on the fields: (`membershipNumber`)',
          ) as Error & { code: string; meta: { target: string[] } }
          err.code = 'P2002'
          err.meta = { target: ['membershipNumber'] }
          throw err
        }
        return { success: true }
      },
      mockDb,
    )

    expect(callCount).toBe(3)
    expect(attemptTracker).toEqual(['CK-000011', 'CK-000012', 'CK-000013'])
    expect(membershipNumber).toBe('CK-000013')
    expect(result).toEqual({ success: true })
  })

  it('does not retry P2002 when the unique collision is on legacyMembershipNumber or email (UF-07)', async () => {
    const mockDb = {
      membership: {
        findFirst: vi.fn().mockResolvedValue({
          membershipNumber: 'CK-000010',
        }),
      },
    } as unknown as Parameters<typeof assignMembershipNumberWithRetry>[1]

    let calls = 0
    await expect(
      assignMembershipNumberWithRetry(async () => {
        calls++
        const err = new Error(
          'Unique constraint failed on index memberships_legacyMembershipNumber_unique',
        ) as Error & { code: string; meta: { target: string[] } }
        err.code = 'P2002'
        err.meta = { target: ['legacyMembershipNumber'] }
        throw err
      }, mockDb),
    ).rejects.toThrow(/legacyMembershipNumber/)
    expect(calls).toBe(1)
  })
})

describe('legacy membership number helpers (UF-07)', () => {
  it('trims values and turns blanks into null', () => {
    expect(normaliseLegacyMembershipNumber(null)).toBeNull()
    expect(normaliseLegacyMembershipNumber(undefined)).toBeNull()
    expect(normaliseLegacyMembershipNumber('')).toBeNull()
    expect(normaliseLegacyMembershipNumber('   \t  ')).toBeNull()
    expect(normaliseLegacyMembershipNumber('  OLD-0042  ')).toBe('OLD-0042')
  })

  it('validates optional legacy numbers and enforces length and control-character limits', () => {
    expect(validateLegacyMembershipNumber('')).toEqual({
      valid: true,
      value: null,
    })
    expect(validateLegacyMembershipNumber('  LEG/2019/007  ')).toEqual({
      valid: true,
      value: 'LEG/2019/007',
    })

    const maxLen = 'A'.repeat(MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH)
    expect(validateLegacyMembershipNumber(maxLen)).toEqual({
      valid: true,
      value: maxLen,
    })

    const tooLong = 'A'.repeat(MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH + 1)
    expect(validateLegacyMembershipNumber(tooLong).valid).toBe(false)

    expect(validateLegacyMembershipNumber('OLD-1\nOLD-2').valid).toBe(false)
    expect(validateLegacyMembershipNumber('OLD\t1').valid).toBe(false)
  })
})
