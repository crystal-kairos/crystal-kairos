/**
 * P4-02 — recipient-specific notifications and in-app delivery (guide P4-02 "How to test"):
 * - each intended recipient has an individual notification record;
 * - a member cannot read/mark another member's notification as read;
 * - an email provider failure leaves a retryable failed delivery and no duplicate notification;
 * - the in-app unread count changes after create/read.
 * The Resend client is always mocked.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const mockSession = vi.hoisted(() => ({ session: null as unknown }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => mockSession.session) }))
vi.mock('@/models/members/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/models/members/actions')>()
  return { ...actual, getSessionHelper: vi.fn(async () => mockSession.session) }
})

import { Resend } from 'resend'
import { prisma } from '@/lib/prisma'
import { AdminPermission, NotificationEventType, UserRole } from '@/generated/prisma/enums'
import {
  countUnreadInApp,
  dispatchNotificationEmails,
  enqueueNotifications,
  getStaffRecipientIds,
  notify,
  setResendClient,
} from '@/features/notification'
import {
  getMyNotificationsAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from '@/models/notifications/actions'
import { deliverReversalNotices } from '@/lib/services/reversal-notifications'

const prefix = `p402-${Date.now()}`
let ownerId: string
let memberA: string
let memberB: string
let adminWith: string
let adminWithout: string
let inactiveMember: string

function sessionFor(id: string, role: UserRole) {
  mockSession.session = { user: { id, role, email: `${id}@example.test` } }
}

beforeAll(async () => {
  ownerId = (await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })).id
  const mk = (tag: string, role: UserRole, isActive = true) =>
    prisma.user.create({
      data: { email: `${prefix}-${tag}@example.test`, name: `P402 ${tag}`, role, isActive, mfaEnabled: role !== UserRole.USER },
    })
  memberA = (await mk('a', UserRole.USER)).id
  memberB = (await mk('b', UserRole.USER)).id
  inactiveMember = (await mk('inactive', UserRole.USER, false)).id
  adminWith = (await mk('admin-with', UserRole.ADMIN)).id
  adminWithout = (await mk('admin-without', UserRole.ADMIN)).id
  await prisma.adminPermissionGrant.create({
    data: { adminUserId: adminWith, permission: AdminPermission.WALLET_WITHDRAWALS_REVIEW, grantedById: ownerId },
  })
})

afterEach(() => {
  setResendClient(null)
  mockSession.session = null
})

afterAll(async () => {
  const ids = [memberA, memberB, inactiveMember, adminWith, adminWithout]
  await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: ids } } })
  await prisma.notification.deleteMany({ where: { OR: [{ recipientId: { in: ids } }, { dedupeKey: { startsWith: prefix } }] } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

describe('P4-02 recipient-specific notifications', () => {
  it('creates one row per recipient and channel, applies audience rules and never duplicates a dedupe key', async () => {
    const res = await enqueueNotifications(prisma, {
      event: NotificationEventType.PAYMENT_CONFIRMED,
      recipientIds: [memberA, memberB, adminWith, inactiveMember, memberA],
      title: 'Payment confirmed',
      message: 'Your payment <b>was</b> confirmed.',
      link: { member: 'wallet' },
      dedupeKey: `${prefix}-confirmed`,
    })
    // Staff are never members (MEMBER audience) and inactive members are skipped.
    expect(res.skippedRecipientIds.sort()).toEqual([adminWith, inactiveMember].sort())
    expect(res.inAppIds).toHaveLength(2)
    expect(res.emailIds).toHaveLength(2)

    const rows = await prisma.notification.findMany({ where: { dedupeKey: `${prefix}-confirmed` } })
    expect(rows).toHaveLength(4)
    for (const id of [memberA, memberB]) {
      const own = rows.filter((r) => r.recipientId === id)
      expect(own.map((r) => r.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
      expect(own.every((r) => r.linkPath === `/dashboard/${id}/wallet`)).toBe(true)
    }
    const email = rows.find((r) => r.channel === 'EMAIL')!
    expect(email.status).toBe('PENDING')
    expect(email.body).toContain('&lt;b&gt;was&lt;/b&gt;') // escaped
    expect(email.body).not.toContain('<b>was</b>')
    expect(rows.find((r) => r.channel === 'IN_APP')!.status).toBe('DELIVERED')

    const again = await enqueueNotifications(prisma, {
      event: NotificationEventType.PAYMENT_CONFIRMED,
      recipientIds: [memberA, memberB],
      title: 'Payment confirmed',
      message: 'again',
      dedupeKey: `${prefix}-confirmed`,
    })
    expect(again.inAppIds).toHaveLength(0)
    expect(again.emailIds).toHaveLength(0)
    expect(await prisma.notification.count({ where: { dedupeKey: `${prefix}-confirmed` } })).toBe(4)
  })

  it('resolves staff recipients by permission (owner always) and gives staff an admin link', async () => {
    const ids = await getStaffRecipientIds([AdminPermission.WALLET_WITHDRAWALS_REVIEW])
    expect(ids).toContain(ownerId)
    expect(ids).toContain(adminWith)
    expect(ids).not.toContain(adminWithout)
    expect(ids).not.toContain(memberA)

    await enqueueNotifications(prisma, {
      event: NotificationEventType.RECOVERY_CASE_OPENED,
      recipientIds: [adminWith, memberA],
      title: 'Recovery',
      message: 'Cases need attention.',
      link: { staff: '/admin/recovery' },
      dedupeKey: `${prefix}-staff`,
    })
    const rows = await prisma.notification.findMany({ where: { dedupeKey: `${prefix}-staff` } })
    expect(new Set(rows.map((r) => r.recipientId))).toEqual(new Set([adminWith]))
    expect(rows.every((r) => r.linkPath === '/admin/recovery')).toBe(true)
  })

  it('a member sees and marks only their own notifications; the unread count follows', async () => {
    const before = await countUnreadInApp(memberA)
    const res = await enqueueNotifications(prisma, [
      { event: NotificationEventType.PENALTY_WAIVED, recipientIds: [memberA], title: 'A1', message: 'a1', dedupeKey: `${prefix}-a1` },
      { event: NotificationEventType.PENALTY_WAIVED, recipientIds: [memberA], title: 'A2', message: 'a2', dedupeKey: `${prefix}-a2` },
      { event: NotificationEventType.PENALTY_WAIVED, recipientIds: [memberB], title: 'B1', message: 'b1', dedupeKey: `${prefix}-b1` },
    ])
    expect(res.inAppIds).toHaveLength(3)
    expect(await countUnreadInApp(memberA)).toBe(before + 2)

    const bRow = await prisma.notification.findFirstOrThrow({
      where: { recipientId: memberB, dedupeKey: `${prefix}-b1`, channel: 'IN_APP' },
    })
    const aRow = await prisma.notification.findFirstOrThrow({
      where: { recipientId: memberA, dedupeKey: `${prefix}-a1`, channel: 'IN_APP' },
    })
    const aEmail = await prisma.notification.findFirstOrThrow({
      where: { recipientId: memberA, dedupeKey: `${prefix}-a1`, channel: 'EMAIL' },
    })

    sessionFor(memberA, UserRole.USER)
    const list = await getMyNotificationsAction({})
    expect(list.success).toBe(true)
    if (!list.success) return
    expect(list.data.items.every((i) => i.id !== bRow.id)).toBe(true)
    expect(list.data.items.some((i) => i.id === aRow.id)).toBe(true)
    // Email rows are not part of the in-app list.
    expect(list.data.items.some((i) => i.id === aEmail.id)).toBe(false)

    // Another member's notification behaves exactly like a missing one and stays unread.
    const forbidden = await markNotificationReadAction(bRow.id)
    expect(forbidden).toMatchObject({ success: false, code: 'NOT_FOUND' })
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: bRow.id } })).readAt).toBeNull()
    // So does one's own email row.
    expect(await markNotificationReadAction(aEmail.id)).toMatchObject({ success: false, code: 'NOT_FOUND' })

    expect(await markNotificationReadAction(aRow.id)).toMatchObject({ success: true })
    expect(await countUnreadInApp(memberA)).toBe(before + 1)
    expect(await markNotificationReadAction(aRow.id)).toMatchObject({ success: true }) // idempotent

    expect(await markAllNotificationsReadAction()).toMatchObject({ success: true })
    expect(await countUnreadInApp(memberA)).toBe(0)
    expect(await countUnreadInApp(memberB)).toBeGreaterThan(0)

    mockSession.session = null
    expect(await markAllNotificationsReadAction()).toMatchObject({ success: false, code: 'UNAUTHENTICATED' })
  })

  it('a provider failure leaves a retryable FAILED row; the retry reuses the row and idempotency key', async () => {
    let calls = 0
    const send = vi.fn().mockImplementation(async () => {
      calls += 1
      if (calls === 1) return { data: null, error: { message: 'Upstream 503 for p402@example.test', name: 'application_error' } }
      return { data: { id: `msg_${prefix}` }, error: null }
    })
    setResendClient({ emails: { send } } as unknown as Resend)

    const res = await enqueueNotifications(prisma, {
      event: NotificationEventType.WALLET_WITHDRAWAL_PAID,
      recipientIds: [memberB],
      title: 'Withdrawal paid',
      message: 'Paid.',
      dedupeKey: `${prefix}-retry`,
    })
    const [emailId] = res.emailIds
    const first = await dispatchNotificationEmails({ ids: [emailId] })
    expect(first).toMatchObject({ attempted: 1, sent: 0, failed: 1 })
    let row = await prisma.notification.findUniqueOrThrow({ where: { id: emailId } })
    expect(row.status).toBe('FAILED')
    expect(row.retryable).toBe(true)
    expect(row.attemptCount).toBe(1)
    expect(row.failureCode).toBe('RESEND_SEND_FAILED')
    expect(row.errorMsg).not.toContain('p402@example.test')

    // Not yet due (back-off 5 minutes): the job leaves it alone.
    const tooEarly = await dispatchNotificationEmails({ ids: [emailId], now: new Date() })
    expect(tooEarly.attempted).toBe(0)

    // (runNotificationDispatchJob does the same for every due row; scoped by id here so this test
    // does not send other test files' rows from the shared database.)
    const later = new Date(Date.now() + 6 * 60_000)
    await dispatchNotificationEmails({ ids: [emailId], now: later })
    row = await prisma.notification.findUniqueOrThrow({ where: { id: emailId } })
    expect(row.status).toBe('SENT')
    expect(row.externalId).toBe(`msg_${prefix}`)
    expect(row.attemptCount).toBe(2)
    expect(row.deliveredAt).toBeNull()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: `notification/${emailId}` })
    expect(send.mock.calls[1][1]).toEqual({ idempotencyKey: `notification/${emailId}` })
    expect(send.mock.calls[1][0].to).toEqual([`${prefix}-b@example.test`])
    expect(await prisma.notification.count({ where: { dedupeKey: `${prefix}-retry`, channel: 'EMAIL' } })).toBe(1)

    // A SENT row is never sent again.
    await dispatchNotificationEmails({ ids: [emailId], now: new Date(Date.now() + 3_600_000) })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('stops retrying after the maximum number of attempts', async () => {
    const send = vi.fn().mockRejectedValue(new Error('network down'))
    setResendClient({ emails: { send } } as unknown as Resend)
    const res = await enqueueNotifications(prisma, {
      event: NotificationEventType.MFA_RESET,
      recipientIds: [memberB],
      title: 'Reset',
      message: 'x',
      dedupeKey: `${prefix}-max`,
    })
    const [emailId] = res.emailIds
    let now = Date.now()
    for (let i = 0; i < 7; i++) {
      now += 2 * 3_600_000
      await dispatchNotificationEmails({ ids: [emailId], now: new Date(now) })
    }
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: emailId } })
    expect(row.attemptCount).toBe(5)
    expect(row.retryable).toBe(false)
    expect(row.failureCode).toBe('RESEND_REQUEST_ERROR')
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('notify() never throws and sends emails only to the recipient’s own address', async () => {
    const send = vi.fn().mockResolvedValue({ data: { id: 'msg_ok' }, error: null })
    setResendClient({ emails: { send } } as unknown as Resend)
    const res = await notify({
      event: NotificationEventType.ACCOUNT_UNLOCKED,
      recipientIds: [adminWithout],
      title: 'Unlocked',
      message: 'ok',
      link: { account: '/security' },
      dedupeKey: `${prefix}-notify`,
    })
    expect(res?.inAppIds).toHaveLength(1)
    await dispatchNotificationEmails({ ids: res!.emailIds })
    expect(send.mock.calls[0][0].to).toEqual([`${prefix}-admin-without@example.test`])
    // Bad input is logged, not thrown.
    const bad = await notify({ event: 'NOT_AN_EVENT' as never, recipientIds: [memberA], title: 'x', message: 'y' })
    expect(bad === null || bad.inAppIds.length === 0).toBe(true)
  })

  it('reversal notices (P3-09) become in-app and email outbox rows, once per dedupe key', async () => {
    const notice = {
      recipientId: memberA,
      subject: 'Payment PAY-TEST reversed',
      message: 'Your payment was reversed.',
      memberPath: 'wallet',
      dedupeKey: `${prefix}-reversal`,
    }
    await deliverReversalNotices([notice], ownerId)
    await deliverReversalNotices([notice], ownerId)
    const rows = await prisma.notification.findMany({ where: { dedupeKey: `${prefix}-reversal` } })
    expect(rows.map((r) => r.channel).sort()).toEqual(['EMAIL', 'IN_APP'])
    expect(rows.every((r) => r.type === NotificationEventType.REVERSAL_PERFORMED && r.recipientId === memberA)).toBe(true)
    expect(rows.find((r) => r.channel === 'IN_APP')?.linkPath).toBe(`/dashboard/${memberA}/wallet`)
  })
})
