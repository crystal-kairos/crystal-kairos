import { describe, expect, it } from 'vitest'
import { parseCsvRecords } from '@/lib/import/csv'
import {
  buildMembersCsv,
  MEMBERS_EXPORT_HEADERS,
  UTF8_BOM,
} from '@/lib/domain/members-export'

describe('members CSV export builder (UF-07)', () => {
  it('starts with a UTF-8 BOM, uses CRLF for Excel, includes old membership number, and omits bank details', () => {
    const csv = buildMembersCsv([
      {
        name: 'Ada "Chief" Obi, Jr.',
        membershipNumber: 'CK-000012',
        legacyMembershipNumber: 'OLD-2019-04',
        gender: 'FEMALE',
        email: 'ada@example.test',
        phone: '+2348031110001',
        status: 'APPROVED',
        createdAt: new Date('2026-12-08T09:30:00.000Z'),
      },
      {
        name: '=HYPERLINK("http://evil.test")',
        membershipNumber: null,
        legacyMembershipNumber: null,
        gender: null,
        email: 'formula@example.test',
        phone: null,
        status: 'PENDING',
        createdAt: '2026-12-07T23:30:00.000Z', // 00:30 on Dec 8 in Africa/Lagos (UTC+1)
      },
    ])

    expect(csv.startsWith(UTF8_BOM)).toBe(true)
    expect(csv.includes('\r\n')).toBe(true)

    const headersLower = MEMBERS_EXPORT_HEADERS.map((h) => h.toLowerCase())
    expect(headersLower).toContain('old membership number')
    expect(headersLower.some((h) => h.includes('bank') || h.includes('account'))).toBe(false)

    const parsed = parseCsvRecords(csv)
    expect(parsed).toHaveLength(3)
    expect(parsed[0].fields).toEqual([...MEMBERS_EXPORT_HEADERS])
    expect(parsed[1].fields).toEqual([
      'Ada "Chief" Obi, Jr.',
      'CK-000012',
      'OLD-2019-04',
      'Female',
      'ada@example.test',
      "'+2348031110001",
      'Approved',
      '2026-12-08',
    ])
    expect(parsed[2].fields).toEqual([
      '\'=HYPERLINK("http://evil.test")',
      '',
      '',
      '',
      'formula@example.test',
      '',
      'Pending',
      '2026-12-08',
    ])
  })
})
