import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder: { session: unknown } = { session: null }

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('@/models/members/actions', () => ({
  getSessionHelper: vi.fn(async () => mockSessionHolder.session),
}))

import { prisma } from '@/lib/prisma'
import { AdminPermission, MembershipStatus, UserRole } from '@/generated/prisma/enums'
import { getAdminDashboardStats } from '@/models/admin/query'

/**
 * UF-06: the admin dashboard shows real data only. "Recent admin actions" are the latest
 * staff audit events that changed data (UF-03 classifier), linked to `/admin/activity`.
 */
describe('Admin dashboard stats (UF-06)', () => {
  const prefix = `uf06_${Date.now()}`
  const OWNER_ID = '00000000-0000-4000-8000-000000000001'
  // Dated in the future so that events written by other suites running at the same time
  // never push these out of the latest eight.
  const base = Date.now() + 10 * 24 * 60 * 60 * 1000
  const at = (minutes: number) => new Date(base + minutes * 60 * 1000)
  const eventIds: string[] = []
  const userIds: string[] = []
  let adminWithAudit: { id: string; email: string; name: string | null }
  let adminWithoutAudit: { id: string; email: string; name: string | null }
  let member: { id: string }

  const sessionFor = (u: { id: string; email: string; name: string | null }, role: UserRole) => {
    mockSessionHolder.session = {
      user: { id: u.id, email: u.email, name: u.name, role, sessionVersion: 0 },
    }
  }

  beforeAll(async () => {
    adminWithAudit = await prisma.user.create({
      data: {
        email: `${prefix}_auditor@example.test`,
        username: `${prefix}_auditor`,
        name: 'UF06 Auditor',
        role: UserRole.ADMIN,
        isActive: true,
        mfaEnabled: true,
      },
    })
    adminWithoutAudit = await prisma.user.create({
      data: {
        email: `${prefix}_clerk@example.test`,
        username: `${prefix}_clerk`,
        name: 'UF06 Clerk',
        role: UserRole.ADMIN,
        isActive: true,
        mfaEnabled: true,
      },
    })
    member = await prisma.user.create({
      data: {
        email: `${prefix}_member@example.test`,
        username: `${prefix}_member`,
        name: 'UF06 Member',
        role: UserRole.USER,
        isActive: true,
        membership: {
          create: {
            status: MembershipStatus.APPROVED,
            approvedAt: new Date(),
            membershipNumber: `${prefix}-M1`,
          },
        },
      },
    })
    userIds.push(adminWithAudit.id, adminWithoutAudit.id, member.id)
    await prisma.adminPermissionGrant.createMany({
      data: [
        { adminUserId: adminWithAudit.id, permission: AdminPermission.AUDIT_READ, grantedById: OWNER_ID },
        { adminUserId: adminWithoutAudit.id, permission: AdminPermission.SAVINGS_PAYMENTS_REVIEW, grantedById: OWNER_ID },
      ],
    })

    const events = [
      // Shown: staff change that was applied
      { action: 'PAYMENT.CONFIRMED', actorId: adminWithAudit.id, actorRole: UserRole.ADMIN, outcome: 'SUCCESS', minutes: 1, affectedUserId: member.id },
      // Hidden: refused attempt changed nothing
      { action: 'SECURITY.AD_HOC_CREATION_BLOCKED', actorId: adminWithAudit.id, actorRole: UserRole.ADMIN, outcome: 'BLOCKED', minutes: 2 },
      // Hidden: read-only and sign-in events
      { action: 'RECONCILIATION.EXPORTED', actorId: adminWithAudit.id, actorRole: UserRole.ADMIN, outcome: 'SUCCESS', minutes: 3 },
      { action: 'AUTH.SIGN_IN_SUCCESS', actorId: adminWithAudit.id, actorRole: UserRole.ADMIN, outcome: 'SUCCESS', minutes: 4 },
      // Hidden: member's own action and a system job (no staff actor)
      { action: 'PAYMENT.SUBMITTED', actorId: member.id, actorRole: UserRole.USER, outcome: 'SUCCESS', minutes: 5 },
      { action: 'PAYMENT.CONFIRMED', actorId: null, actorRole: null, outcome: 'SUCCESS', minutes: 6 },
      // Shown: staff actor although the service did not record `actorRole`
      { action: 'SAVINGS.PLAN_ACTIVATED', actorId: adminWithAudit.id, actorRole: null, outcome: 'SUCCESS', minutes: 6.5 },
      // Shown: newest
      { action: 'MEMBER.STATUS_CHANGED', actorId: OWNER_ID, actorRole: UserRole.OWNER, outcome: 'SUCCESS', minutes: 7, affectedUserId: member.id },
    ]
    for (const e of events) {
      const row = await prisma.auditEvent.create({
        data: {
          action: e.action,
          actorId: e.actorId,
          actorRole: e.actorRole,
          affectedUserId: e.affectedUserId ?? null,
          entityType: 'Uf06Entity',
          entityId: `${prefix}-${e.minutes}`,
          outcome: e.outcome,
          correlationId: `${prefix}-corr`,
          createdAt: at(e.minutes),
          timestamp: at(e.minutes),
        },
      })
      eventIds.push(row.id)
    }
  })

  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { id: { in: eventIds } } })
    await prisma.membership.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: userIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  })

  it('lists only staff events that changed data, newest first, each linking to the activity log', async () => {
    sessionFor(adminWithAudit, UserRole.ADMIN)
    const res = await getAdminDashboardStats()
    expect(res.success).toBe(true)
    const actions = res.data!.recentActions!
    expect(actions.length).toBeLessThanOrEqual(8)

    const mine = actions.filter((a) => a.entityType === 'Uf06Entity')
    expect(mine.map((a) => a.action)).toEqual(['MEMBER.STATUS_CHANGED', 'SAVINGS.PLAN_ACTIVATED', 'PAYMENT.CONFIRMED'])
    expect(mine[0].href).toBe(`/admin/activity?q=${mine[0].id}`)
    expect(mine[0].affectedMember).toBe(`${prefix}-M1`)
    expect(mine[2].adminName).toBe('UF06 Auditor')
    // The dashboard row and the activity page agree: the event is a real AuditEvent row.
    expect(eventIds).toContain(mine[0].id)
  })

  it('returns real queue counts and the new-member count', async () => {
    sessionFor(adminWithAudit, UserRole.ADMIN)
    const res = await getAdminDashboardStats()
    expect(res.success).toBe(true)
    const data = res.data!
    const [pendingApplications, pendingReceipts] = await Promise.all([
      prisma.membership.count({ where: { status: MembershipStatus.PENDING } }),
      prisma.paymentSubmission.count({ where: { status: 'SUBMITTED' } }),
    ])
    // Other suites can write in between; the dashboard figure is a live count of the same rows.
    expect(data.pendingApplicationsCount).toBeGreaterThanOrEqual(0)
    expect(Math.abs(data.pendingApplicationsCount - pendingApplications)).toBeLessThanOrEqual(5)
    expect(Math.abs(data.pendingReceiptsCount - pendingReceipts)).toBeLessThanOrEqual(5)
    expect(data.newMembersCount).toBeGreaterThanOrEqual(1)
    expect(data.newMembersCount).toBeLessThanOrEqual(data.activeMembersCount)
  })

  it('hides recent actions from staff who cannot read the audit log', async () => {
    sessionFor(adminWithoutAudit, UserRole.ADMIN)
    const res = await getAdminDashboardStats()
    expect(res.success).toBe(true)
    expect(res.data!.recentActions).toBeNull()
  })

  it('refuses members', async () => {
    mockSessionHolder.session = {
      user: { id: member.id, email: `${prefix}_member@example.test`, name: 'UF06 Member', role: UserRole.USER, sessionVersion: 0 },
    }
    const res = await getAdminDashboardStats()
    expect(res.success).toBe(false)
  })
})
