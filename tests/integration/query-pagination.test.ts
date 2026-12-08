import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder: { session: unknown } = { session: null }

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('@/models/members/actions', () => ({
  getSessionHelper: vi.fn(async () => mockSessionHolder.session),
}))

import { prisma } from '@/lib/prisma'
import {
  LoanStatus,
  MembershipStatus,
  SavingsFrequency,
  SavingsStatus,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'
import { getAllMembers, getLoanRecords } from '@/models/members/query'
import { getAllLoansQuery, getAllUserSavings } from '@/models/admin/query'
import { queryAuditEvents, queryMemberAuditEvents } from '@/lib/services/audit.service'

/**
 * P5-03: server-side pagination returns every row exactly once even when rows share the sort
 * value, filters combine, and the browser cannot pick the sort column or page size.
 */
const OWNER_ID = '00000000-0000-4000-8000-000000000001'
const prefix = `p503${Date.now()}`
const sameInstant = new Date('2026-03-04T10:00:00.000Z')
const memberIds: string[] = []

function asUser(user: { id: string; email: string; name: string; role: UserRole }) {
  mockSessionHolder.session = {
    user: { id: user.id, email: user.email, name: user.name, role: user.role, sessionVersion: 0 },
  }
}

/** Walk every page and return the ids in order. */
async function collect(fetchPage: (page: number) => Promise<{ ids: string[]; totalPages: number; total: number }>) {
  const first = await fetchPage(1)
  const ids = [...first.ids]
  for (let p = 2; p <= first.totalPages; p++) ids.push(...(await fetchPage(p)).ids)
  return { ids, total: first.total, totalPages: first.totalPages }
}

describe('Query pagination and filters (P5-03)', () => {
  let owner: { id: string; email: string; name: string; role: UserRole }

  beforeAll(async () => {
    owner = await prisma.user.findUniqueOrThrow({
      where: { id: OWNER_ID },
      select: { id: true, email: true, name: true, role: true },
    })
    // 13 members created at the same instant: 9 approved, 4 pending.
    for (let i = 0; i < 13; i++) {
      const u = await prisma.user.create({
        data: {
          email: `${prefix}_m${i}@example.test`,
          username: `${prefix}_m${i}`,
          name: `${prefix} Member ${String(i).padStart(2, '0')}`,
          role: UserRole.USER,
          createdAt: sameInstant,
          membership: {
            create: { status: i < 9 ? MembershipStatus.APPROVED : MembershipStatus.PENDING, createdAt: sameInstant },
          },
        },
      })
      memberIds.push(u.id)
    }
    // 11 loans and 11 savings plans, all created at the same instant, spread over three members.
    const loanStatuses = [LoanStatus.PENDING, LoanStatus.ACTIVE, LoanStatus.ACTIVE, LoanStatus.COMPLETED]
    for (let i = 0; i < 11; i++) {
      await prisma.loan.create({
        data: {
          userId: memberIds[i % 3],
          requestedAmount: 100_000,
          interestRate: 5,
          duration: 6,
          purpose: 'P5-03 pagination test',
          status: loanStatuses[i % loanStatuses.length],
          createdAt: sameInstant,
          requestedAt: sameInstant,
        },
      })
      await prisma.savings.create({
        data: {
          userId: memberIds[i % 3],
          savingsType: SavingsType.REGULAR,
          frequency: SavingsFrequency.MONTHLY,
          targetAmount: 5_000,
          durationMonths: 6,
          ratePercentSnapshot: 5,
          rateVersionSnapshot: 1,
          status: i % 2 === 0 ? SavingsStatus.PENDING : SavingsStatus.CANCELLED,
          createdAt: sameInstant,
        },
      })
    }
  })

  afterAll(async () => {
    await prisma.loan.deleteMany({ where: { userId: { in: memberIds } } })
    await prisma.savings.deleteMany({ where: { userId: { in: memberIds } } })
    await prisma.$disconnect()
  })

  it('pages members without duplicates or gaps when they share createdAt, and filters combine', async () => {
    asUser(owner)
    const all = await collect(async (page) => {
      const res = await getAllMembers({ page, pageSize: 4, sortField: 'createdAt', sortDirection: 'asc', search: prefix })
      expect(res.success).toBe(true)
      return { ids: res.data.map((m) => m.id), totalPages: res.meta.totalPages, total: res.meta.total }
    })
    expect(all.total).toBe(13)
    expect(all.totalPages).toBe(4)
    expect(new Set(all.ids).size).toBe(13)
    expect([...all.ids].sort()).toEqual([...memberIds].sort())

    const approved = await getAllMembers({
      page: 1,
      pageSize: 50,
      sortField: 'name',
      sortDirection: 'desc',
      search: prefix,
      status: MembershipStatus.APPROVED,
    })
    expect(approved.meta.total).toBe(9)
    expect(approved.data.map((m) => m.name)).toEqual(
      [...approved.data.map((m) => m.name)].sort().reverse(),
    )
  })

  it('ignores a sort column or page size the table does not offer', async () => {
    asUser(owner)
    const res = await getAllMembers({
      page: 1,
      pageSize: 100_000,
      sortField: 'passwordHash',
      sortDirection: 'sideways' as 'asc',
      search: prefix,
    })
    expect(res.success).toBe(true)
    expect(res.meta.pageSize).toBe(100)
    expect(res.data).toHaveLength(13)

    // Sorting by a related column (membership status) works instead of failing.
    const byStatus = await getAllMembers({ page: 1, pageSize: 20, sortField: 'status', sortDirection: 'asc', search: prefix })
    expect(byStatus.success).toBe(true)
    expect(byStatus.data).toHaveLength(13)
  })

  it('pages the admin loans list with status + member search in the database', async () => {
    asUser(owner)
    const all = await collect(async (page) => {
      const res = await getAllLoansQuery({ search: prefix, page, pageSize: 3 })
      expect(res.success).toBe(true)
      return { ids: res.data!.items.map((l) => l.id), totalPages: res.data!.meta.totalPages, total: res.data!.meta.total }
    })
    expect(all.total).toBe(11)
    expect(new Set(all.ids).size).toBe(11)

    const active = await getAllLoansQuery({ search: prefix, status: 'ACTIVE', page: '1' })
    expect(active.data!.meta.total).toBe(6)
    expect(active.data!.items.every((l) => l.status === LoanStatus.ACTIVE)).toBe(true)
    expect(active.data!.counts.all).toBeGreaterThanOrEqual(11)

    // Unknown status from the URL is ignored rather than passed to the database.
    const bogus = await getAllLoansQuery({ search: prefix, status: 'HACKED', page: 'x' })
    expect(bogus.success).toBe(true)
    expect(bogus.data!.status).toBeNull()
    expect(bogus.data!.meta).toMatchObject({ page: 1, total: 11 })

    // A member's own loan history pages the same way.
    const member = await prisma.user.findUniqueOrThrow({ where: { id: memberIds[0] }, select: { id: true, email: true, name: true, role: true } })
    asUser(member)
    const history = await collect(async (page) => {
      const res = await getLoanRecords(member.id, { page, pageSize: 2 })
      return { ids: res.data.map((l) => l.id), totalPages: res.meta.totalPages, total: res.meta.total }
    })
    expect(history.total).toBe(4)
    expect(new Set(history.ids).size).toBe(4)
  })

  it('refuses the admin lists to members', async () => {
    const member = await prisma.user.findUniqueOrThrow({ where: { id: memberIds[1] }, select: { id: true, email: true, name: true, role: true } })
    asUser(member)
    expect((await getAllLoansQuery({})).success).toBe(false)
    expect((await getAllUserSavings({})).success).toBe(false)
    expect((await getAllMembers({ page: 1, pageSize: 5, sortField: 'createdAt', sortDirection: 'asc' })).success).toBe(false)
  })

  it('pages the admin savings plans list with status + search', async () => {
    asUser(owner)
    const all = await collect(async (page) => {
      const res = await getAllUserSavings({ search: prefix, page, pageSize: 4 })
      expect(res.success).toBe(true)
      return { ids: res.data!.items.map((s) => s.id), totalPages: res.data!.meta.totalPages, total: res.data!.meta.total }
    })
    expect(all.total).toBe(11)
    expect(new Set(all.ids).size).toBe(11)

    const pending = await getAllUserSavings({ search: prefix, status: 'PENDING' })
    expect(pending.data!.meta.total).toBe(6)
  })

  it('pages audit events written in one transaction (same createdAt) exactly once', async () => {
    const memberId = memberIds[12]
    // Events written in one transaction share the transaction timestamp.
    await prisma.$transaction(async (tx) => {
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`
      await tx.auditEvent.createMany({
        data: Array.from({ length: 23 }, (_, i) => ({
          action: i % 2 === 0 ? 'P503.TEST_EVEN' : 'P503.TEST_ODD',
          entityType: 'User',
          entityId: memberId,
          affectedUserId: memberId,
          actorId: OWNER_ID,
          actorRole: UserRole.OWNER,
          createdAt: now,
          timestamp: now,
        })),
      })
    })

    const memberView = await collect(async (page) => {
      const res = await queryMemberAuditEvents({ memberId, page, pageSize: 5 })
      return { ids: res.events.map((e) => e.id), totalPages: res.totalPages, total: res.total }
    })
    expect(memberView.total).toBe(23)
    expect(new Set(memberView.ids).size).toBe(23)

    const adminView = await collect(async (page) => {
      const res = await queryAuditEvents({ affectedUserId: memberId, page, pageSize: 6 })
      return { ids: res.events.map((e) => e.id), totalPages: res.totalPages, total: res.total }
    })
    expect(adminView.total).toBe(23)
    expect(new Set(adminView.ids).size).toBe(23)

    // Action + entity + date filters combine; a date-only "to" includes the whole Lagos day.
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { affectedUserId: memberId }, select: { createdAt: true } })
    const lagosDay = new Date(event.createdAt.getTime() + 3_600_000).toISOString().slice(0, 10)
    const filtered = await queryAuditEvents({
      affectedUserId: memberId,
      entityType: 'User',
      action: 'P503.TEST_EVEN',
      startDate: lagosDay,
      endDate: lagosDay,
      pageSize: 50,
    })
    expect(filtered.total).toBe(12)
    expect(filtered.events.every((e) => e.action === 'P503.TEST_EVEN')).toBe(true)

    const dayBefore = new Date(new Date(`${lagosDay}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10)
    const before = await queryAuditEvents({ affectedUserId: memberId, endDate: dayBefore })
    expect(before.total).toBe(0)
  })
})
