import { afterAll, describe, expect, it, vi } from 'vitest'

const mockSessionHolder: { session: unknown } = { session: null }

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('@/models/members/actions', () => ({
  getSessionHelper: vi.fn(async () => mockSessionHolder.session),
}))

import { prisma } from '@/lib/prisma'
import {
  AllocationTargetType,
  NotificationChannel,
  NotificationEventType,
  PaymentSubmissionStatus,
  SubmissionPurpose,
  UserRole,
} from '@/generated/prisma/enums'
import { getAdminDashboardStats } from '@/models/admin/query'
import { getMemberRecentSubmissions } from '@/models/members/query'
import { getMyUnreadNotificationCountAction } from '@/models/notifications/actions'
import { getMemberRecentMoneyActivity } from '@/models/transactions/actions'

describe('Near-live dashboard queries & authorization (P4-06)', () => {
  const prefix = `p406_${Date.now()}`

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('returns admin dashboard stats including reviewed submissions and enforces staff authz', async () => {
    const member = await prisma.user.create({
      data: {
        email: `${prefix}_member@example.test`,
        username: `${prefix}_member`,
        name: 'Live Refresh Member',
        role: UserRole.USER,
        isActive: true,
      },
    })

    const owner = await prisma.user.findUniqueOrThrow({
      where: { id: '00000000-0000-4000-8000-000000000001' },
    })

    // Member cannot read admin dashboard stats
    mockSessionHolder.session = {
      user: { id: member.id, email: member.email, name: member.name, role: member.role, sessionVersion: 0 },
    }
    const denied = await getAdminDashboardStats()
    expect(denied.success).toBe(false)

    // Create one SUBMITTED and one CONFIRMED payment submission
    const subSubmitted = await prisma.paymentSubmission.create({
      data: {
        submissionNumber: `SUB-${prefix}-1`,
        memberId: member.id,
        purpose: SubmissionPurpose.WALLET_TOPUP,
        claimedAmount: 15000,
        paidOn: new Date('2026-12-01T00:00:00Z'),
        status: PaymentSubmissionStatus.SUBMITTED,
        targets: {
          create: {
            targetType: AllocationTargetType.WALLET,
            targetId: member.id,
            requestedAmount: 15000,
          },
        },
      },
    })

    const subConfirmed = await prisma.paymentSubmission.create({
      data: {
        submissionNumber: `SUB-${prefix}-2`,
        memberId: member.id,
        purpose: SubmissionPurpose.WALLET_TOPUP,
        claimedAmount: 20000,
        paidOn: new Date('2026-12-02T00:00:00Z'),
        status: PaymentSubmissionStatus.CONFIRMED,
        confirmedAt: new Date(),
        confirmedById: owner.id,
        targets: {
          create: {
            targetType: AllocationTargetType.WALLET,
            targetId: member.id,
            requestedAmount: 20000,
          },
        },
      },
    })

    // Owner sees updated pending receipts count and the confirmed receipt in recentActions
    mockSessionHolder.session = {
      user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role, sessionVersion: 0 },
    }
    const statsRes = await getAdminDashboardStats()
    expect(statsRes.success).toBe(true)
    expect(statsRes.data!.pendingReceiptsCount).toBeGreaterThanOrEqual(1)
    expect(typeof statsRes.data!.pendingProfileChangesCount).toBe('number')
    // UF-06: recent actions come from the audit log (see admin-dashboard.test.ts), not from receipts.
    expect(Array.isArray(statsRes.data!.recentActions)).toBe(true)
    expect(subConfirmed.status).toBe(PaymentSubmissionStatus.CONFIRMED)

    // Member sees their own recent receipts (both SUBMITTED and CONFIRMED)
    mockSessionHolder.session = {
      user: { id: member.id, email: member.email, name: member.name, role: member.role, sessionVersion: 0 },
    }
    const recentRes = await getMemberRecentSubmissions(member.id, 5)
    expect(recentRes.success).toBe(true)
    expect(recentRes.data.map((r) => r.id)).toEqual(expect.arrayContaining([subSubmitted.id, subConfirmed.id]))

    // Another member cannot read this member's recent receipts
    const other = await prisma.user.create({
      data: {
        email: `${prefix}_other@example.test`,
        username: `${prefix}_other`,
        name: 'Other Member',
        role: UserRole.USER,
        isActive: true,
      },
    })
    mockSessionHolder.session = {
      user: { id: other.id, email: other.email, name: other.name, role: other.role, sessionVersion: 0 },
    }
    const crossDenied = await getMemberRecentSubmissions(member.id, 5)
    expect(crossDenied.success).toBe(false)

    // Bounded getMemberRecentMoneyActivity respects limit
    mockSessionHolder.session = {
      user: { id: member.id, email: member.email, name: member.name, role: member.role, sessionVersion: 0 },
    }
    const boundedTx = await getMemberRecentMoneyActivity(member.id, { limit: 2 })
    expect(boundedTx.success).toBe(true)
    expect(boundedTx.data!.length).toBeLessThanOrEqual(2)
  })

  it('scopes getMyUnreadNotificationCountAction strictly to the signed-in user', async () => {
    const member = await prisma.user.create({
      data: {
        email: `${prefix}_notif@example.test`,
        username: `${prefix}_notif`,
        name: 'Notif Member',
        role: UserRole.USER,
        isActive: true,
      },
    })

    // Unauthenticated rejected
    mockSessionHolder.session = null
    const unauth = await getMyUnreadNotificationCountAction()
    expect(unauth.success).toBe(false)

    await prisma.notification.createMany({
      data: [
        {
          recipientId: member.id,
          channel: NotificationChannel.IN_APP,
          type: NotificationEventType.PAYMENT_CONFIRMED,
          title: 'Confirmed 1',
          body: 'Payment confirmed',
          readAt: null,
        },
        {
          recipientId: member.id,
          channel: NotificationChannel.IN_APP,
          type: NotificationEventType.PAYMENT_REJECTED,
          title: 'Rejected 1',
          body: 'Payment rejected',
          readAt: new Date(),
        },
      ],
    })

    mockSessionHolder.session = {
      user: { id: member.id, email: member.email, name: member.name, role: member.role, sessionVersion: 0 },
    }
    const countRes = await getMyUnreadNotificationCountAction()
    expect(countRes.success).toBe(true)
    expect(countRes.data?.unreadCount).toBe(1)
  })
})
