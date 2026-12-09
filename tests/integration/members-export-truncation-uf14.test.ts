import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { Gender, MembershipStatus, UserRole } from '@/generated/prisma/enums'
import {
  buildMembersExportCsv,
  EXPORT_MAX_ROWS,
} from '@/lib/services/members-query.service'
import { parseCsvRecords } from '@/lib/import/csv'
import { assertIsolatedTestDatabase } from '../support/test-db'

const tag = `uf14_trunc_${Date.now().toString(36)}`

describe('UF-14: Members CSV export truncation metadata', () => {
  beforeAll(async () => {
    assertIsolatedTestDatabase()
    const phoneSuffix = String(Date.now()).slice(-6)
    for (let i = 0; i < 5; i++) {
      await prisma.user.create({
        data: {
          name: `${tag} Member ${i}`,
          email: `${tag}-${i}@example.test`,
          role: UserRole.USER,
          createdAt: new Date(Date.UTC(2026, 8, 1 + i, 12, 0, 0)),
          userInfo: {
            create: {
              gender: i % 2 === 0 ? Gender.FEMALE : Gender.MALE,
              phoneNumber: `+234807${phoneSuffix}${i}`,
            },
          },
          membership: {
            create: {
              status: MembershipStatus.APPROVED,
            },
          },
        },
      })
    }
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('reports truncated: true when matching members exceed maxRows and truncated: false at or below maxRows', async () => {
    expect(EXPORT_MAX_ROWS).toBe(50_000)

    const capped = await buildMembersExportCsv(
      { search: tag, sortField: 'createdAt', sortDirection: 'desc' },
      prisma,
      { maxRows: 3 },
    )
    expect(capped.rowCount).toBe(3)
    expect(capped.truncated).toBe(true)
    expect(capped.maxRows).toBe(3)
    // Header + 3 rows
    expect(parseCsvRecords(capped.csv)).toHaveLength(4)

    // Exact boundary (5 rows with maxRows: 5) must NOT be reported as truncated
    const exact = await buildMembersExportCsv(
      { search: tag, sortField: 'createdAt', sortDirection: 'desc' },
      prisma,
      { maxRows: 5 },
    )
    expect(exact.rowCount).toBe(5)
    expect(exact.truncated).toBe(false)
    expect(exact.maxRows).toBe(5)
    expect(parseCsvRecords(exact.csv)).toHaveLength(6)

    // Under cap (5 rows with maxRows: 10)
    const under = await buildMembersExportCsv(
      { search: tag, sortField: 'createdAt', sortDirection: 'desc' },
      prisma,
      { maxRows: 10 },
    )
    expect(under.rowCount).toBe(5)
    expect(under.truncated).toBe(false)
  })
})
