/**
 * P4-05 — Controlled custom and bulk notifications integration suite (guide "How to test"):
 * - Preview audience count equals actual recipient records (staff and inactive accounts excluded).
 * - A user without NOTIFICATIONS_MANAGE cannot preview, send, schedule, cancel or inspect campaigns.
 * - Explicit confirmation is enforced on the server for large/broad sends and stale counts are rejected.
 * - Bulk send creates one record per recipient, and one delivery failure does not hide other recipients' statuses.
 * - Event deduplication prevents repeated reminders for the same underlying event.
 * - Scheduled messages do not send before the scheduled time, can be cancelled before dispatch,
 *   and dispatch idempotently once due.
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
import {
  AdminPermission,
  EAjoDuration,
  EAjoFrequency,
  EAjoMemberStatus,
  EAjoStatus,
  LoanStatus,
  MembershipStatus,
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationCampaignStatus,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  PaymentPeriodStatus,
  PenaltyCapType,
  UserRole,
} from '@/generated/prisma/enums'
import { lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { dispatchNotificationEmails, setResendClient } from '@/features/notification'
import { sendBulkMemberNotification } from '@/features/notification/campaigns/campaign.service'
import { runScheduledCampaignsJob } from '@/lib/jobs/scheduled-campaigns.job'
import {
  cancelScheduledCampaignAction,
  getBroadcastsOverviewAction,
  getCampaignDetailAction,
  previewCustomNotificationAction,
  retryCampaignEmailAction,
  scheduleCustomNotificationAction,
  searchMembersForNotificationAction,
  sendCustomNotificationNowAction,
  sendCustomNotificationTestAction,
} from '@/models/notifications/campaigns'

const prefix = `p405-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
let ownerId: string
let adminWithId: string
let adminWithoutId: string
let memberAId: string // active, approved, due loan instalment
let memberBId: string // active, approved, active e-ajo participant
let memberCId: string // active, pending membership, no obligations
let inactiveMemberId: string // inactive, approved
let eajoGroupId: string

const createdUserIds: string[] = []
const createdCampaignIds: string[] = []
const createdLoanIds: string[] = []
const createdGroupIds: string[] = []

function sessionFor(id: string, role: UserRole) {
  mockSession.session = { user: { id, role, email: `${id}@example.test` } }
}

beforeAll(async () => {
  ownerId = (await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })).id

  const createUser = async (
    tag: string,
    role: UserRole,
    opts: { name?: string; isActive?: boolean; membership?: MembershipStatus; memberNumber?: string } = {},
  ) => {
    const u = await prisma.user.create({
      data: {
        email: `${prefix}-${tag}@example.test`,
        name: opts.name ?? `P405 ${tag}`,
        role,
        isActive: opts.isActive ?? true,
        mfaEnabled: role !== UserRole.USER,
      },
    })
    createdUserIds.push(u.id)
    if (opts.membership) {
      await prisma.membership.create({
        data: {
          userId: u.id,
          status: opts.membership,
          membershipNumber: opts.memberNumber ?? null,
        },
      })
    }
    return u.id
  }

  adminWithId = await createUser('admin-with', UserRole.ADMIN)
  adminWithoutId = await createUser('admin-without', UserRole.ADMIN)
  await prisma.adminPermissionGrant.create({
    data: { adminUserId: adminWithId, permission: AdminPermission.NOTIFICATIONS_MANAGE, grantedById: ownerId },
  })

  memberAId = await createUser('member-a', UserRole.USER, {
    name: 'Ada <script>alert(1)</script> Okafor',
    membership: MembershipStatus.APPROVED,
    memberNumber: `${prefix}-001`,
  })
  memberBId = await createUser('member-b', UserRole.USER, {
    name: 'Bola Adeyemi',
    membership: MembershipStatus.APPROVED,
    memberNumber: `${prefix}-002`,
  })
  memberCId = await createUser('member-c', UserRole.USER, {
    name: 'Chidi Nwosu',
    membership: MembershipStatus.PENDING,
  })
  inactiveMemberId = await createUser('member-inactive', UserRole.USER, {
    name: 'Deactivated Member',
    isActive: false,
    membership: MembershipStatus.APPROVED,
    memberNumber: `${prefix}-003`,
  })

  // Create an ACTIVE loan with a due instalment today for memberA
  const today = parseDateOnly(lagosToday())
  const loan = await prisma.loan.create({
    data: {
      userId: memberAId,
      requestedAmount: 100000,
      approvedAmount: 100000,
      duration: 6,
      interestRate: 2.5,
      purpose: 'Working capital',
      status: LoanStatus.ACTIVE,
      disbursedAt: today,
      latePenaltyDailyPercent: 0.5,
      penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      penaltyCapValue: 10,
    },
  })
  createdLoanIds.push(loan.id)
  await prisma.loanInstalment.create({
    data: {
      loanId: loan.id,
      instalmentNumber: 1,
      dueDate: today,
      principalDue: 15000,
      interestDue: 2500,
      status: PaymentPeriodStatus.PENDING,
    },
  })

  // Create an ACTIVE e-ajo group with memberB participating
  const group = await prisma.eAjoGroup.create({
    data: {
      title: `${prefix} E-Ajo Group`,
      description: 'Test group for P4-05',
      contributionAmount: 10000,
      frequency: EAjoFrequency.MONTHLY,
      duration: EAjoDuration.FOUR_MONTHS,
      totalSlots: 4,
      durationMonths: 4,
      startDate: today,
      status: EAjoStatus.ACTIVE,
      createdBy: ownerId,
    },
  })
  eajoGroupId = group.id
  createdGroupIds.push(group.id)
  await prisma.eAjoMember.create({
    data: {
      groupId: group.id,
      userId: memberBId,
      payoutPosition: 2,
      status: EAjoMemberStatus.ACTIVE,
    },
  })
})

afterEach(() => {
  setResendClient(null)
  mockSession.session = null
})

afterAll(async () => {
  if (createdCampaignIds.length > 0) {
    await prisma.notification.deleteMany({ where: { campaignId: { in: createdCampaignIds } } })
    await prisma.notificationCampaign.deleteMany({ where: { id: { in: createdCampaignIds } } })
  }
  await prisma.notification.deleteMany({ where: { recipientId: { in: createdUserIds } } })
  await prisma.eAjoMember.deleteMany({ where: { groupId: { in: createdGroupIds } } })
  await prisma.eAjoGroup.deleteMany({ where: { id: { in: createdGroupIds } } })
  await prisma.loanInstalment.deleteMany({ where: { loanId: { in: createdLoanIds } } })
  await prisma.loan.deleteMany({ where: { id: { in: createdLoanIds } } })
  await prisma.auditEvent.deleteMany({ where: { actorId: { in: createdUserIds } } })
  await prisma.membership.deleteMany({ where: { userId: { in: createdUserIds } } })
  await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: createdUserIds } } })
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
  await prisma.$disconnect()
})

describe('P4-05 controlled custom and bulk notifications', () => {
  it('refuses every custom-notification action to staff without NOTIFICATIONS_MANAGE and to members', async () => {
    const sampleDraft = {
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberAId] },
      channels: [NotificationChannel.IN_APP] as Array<typeof NotificationChannel.IN_APP | typeof NotificationChannel.EMAIL>,
      title: 'Important update',
      message: 'Please review your account schedule.',
    }

    sessionFor(adminWithoutId, UserRole.ADMIN)
    const deniedAdmin = await Promise.all([
      getBroadcastsOverviewAction(),
      searchMembersForNotificationAction({ query: 'Ada' }),
      previewCustomNotificationAction(sampleDraft),
      sendCustomNotificationTestAction({ title: 'Test', message: 'Test body message' }),
      sendCustomNotificationNowAction(sampleDraft),
      scheduleCustomNotificationAction({
        ...sampleDraft,
        scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      cancelScheduledCampaignAction({ campaignId: crypto.randomUUID() }),
      getCampaignDetailAction({ id: crypto.randomUUID() }),
      retryCampaignEmailAction({ campaignId: crypto.randomUUID(), notificationId: crypto.randomUUID() }),
    ])
    for (const r of deniedAdmin) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('FORBIDDEN')
    }

    sessionFor(memberAId, UserRole.USER)
    const deniedMember = await sendCustomNotificationNowAction(sampleDraft)
    expect(deniedMember.success).toBe(false)
    expect(!deniedMember.success && deniedMember.code).toBe('FORBIDDEN')
  })

  it('expands defined audiences accurately, excluding staff and inactive accounts, and preview count equals sent rows', async () => {
    sessionFor(adminWithId, UserRole.ADMIN)

    // 1. SPECIFIC_MEMBERS: includes staff & inactive IDs -> must be excluded cleanly
    const specificPreview = await previewCustomNotificationAction({
      audience: {
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: [memberAId, memberBId, inactiveMemberId, adminWithId, ownerId],
      },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: 'Meeting notice',
      message: 'Please join the general meeting on Friday.',
      memberLinkPath: 'loans',
    })
    expect(specificPreview.success).toBe(true)
    if (!specificPreview.success) return
    expect(specificPreview.data.recipientCount).toBe(2)
    expect(specificPreview.data.excludedCount).toBe(3)
    expect(specificPreview.data.sampleRecipients.map((r) => r.id).sort()).toEqual([memberAId, memberBId].sort())
    expect(specificPreview.data.emailPreview?.html).not.toContain('<script>')

    // 2. ACTIVE_EAJO_PARTICIPANTS scoped to our test group -> matches only memberB
    const eajoPreview = await previewCustomNotificationAction({
      audience: {
        type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS,
        eajoGroupId,
      },
      channels: [NotificationChannel.IN_APP],
      title: 'Group update',
      message: 'Contributions for this month are now open.',
    })
    expect(eajoPreview.success).toBe(true)
    if (eajoPreview.success) {
      expect(eajoPreview.data.recipientCount).toBe(1)
      expect(eajoPreview.data.sampleRecipients[0].id).toBe(memberBId)
    }

    // 3. MEMBERS_WITH_DUE_OBLIGATIONS -> includes memberA, excludes memberB/memberC/inactive/staff
    const duePreview = await previewCustomNotificationAction({
      audience: { type: NotificationAudienceType.MEMBERS_WITH_DUE_OBLIGATIONS },
      channels: [NotificationChannel.IN_APP],
      title: 'Payment reminder',
      message: 'You have an obligation due today.',
    })
    expect(duePreview.success).toBe(true)
    if (duePreview.success) {
      expect(duePreview.data.recipientCount).toBeGreaterThanOrEqual(1)
    }

    // 4. APPROVED_MEMBERS -> requires confirmation even when small, excludes staff & inactive & pending memberC
    const approvedPreview = await previewCustomNotificationAction({
      audience: { type: NotificationAudienceType.APPROVED_MEMBERS },
      channels: [NotificationChannel.IN_APP],
      title: 'Approved members bulletin',
      message: 'Quarterly cooperative bulletin.',
    })
    expect(approvedPreview.success).toBe(true)
    if (approvedPreview.success) {
      expect(approvedPreview.data.requiresConfirmation).toBe(true)
      const ids = approvedPreview.data.sampleRecipients.map((r) => r.id)
      expect(ids).not.toContain(memberCId)
      expect(ids).not.toContain(inactiveMemberId)
      expect(ids).not.toContain(ownerId)
      expect(ids).not.toContain(adminWithId)
    }

    // Sending without confirmation for APPROVED_MEMBERS is rejected on the server
    const unconfirmed = await sendCustomNotificationNowAction({
      audience: { type: NotificationAudienceType.APPROVED_MEMBERS },
      channels: [NotificationChannel.IN_APP],
      title: 'Approved members bulletin',
      message: 'Quarterly cooperative bulletin.',
      confirmed: false,
    })
    expect(unconfirmed.success).toBe(false)
    expect(!unconfirmed.success && unconfirmed.code).toBe('CONFIRMATION_REQUIRED')

    // Sending with a stale expectedRecipientCount is rejected with AUDIENCE_CHANGED
    const stale = await sendCustomNotificationNowAction({
      audience: {
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: [memberAId, memberBId],
      },
      channels: [NotificationChannel.IN_APP],
      title: 'Stale test',
      message: 'Count mismatch test.',
      expectedRecipientCount: 99,
    })
    expect(stale.success).toBe(false)
    expect(!stale.success && stale.code).toBe('AUDIENCE_CHANGED')

    // Sending to our exact e-ajo group creates exactly preview.recipientCount records
    const sentEajo = await sendCustomNotificationNowAction({
      audience: { type: NotificationAudienceType.ACTIVE_EAJO_PARTICIPANTS, eajoGroupId },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: 'Group payout schedule',
      message: 'Your e-ajo group payout calendar is ready.',
      memberLinkPath: 'eajo',
      expectedRecipientCount: 1,
    })
    expect(sentEajo.success).toBe(true)
    if (!sentEajo.success) return
    createdCampaignIds.push(sentEajo.data.campaignId)
    expect(sentEajo.data.recipientCount).toBe(1)
    expect(sentEajo.data.enqueuedInAppCount).toBe(1)
    expect(sentEajo.data.enqueuedEmailCount).toBe(1)
  })

  it('creates one record per recipient, isolates individual email failures, retries one recipient, and logs audit', async () => {
    sessionFor(adminWithId, UserRole.ADMIN)

    const sendRes = await sendCustomNotificationNowAction({
      audience: {
        type: NotificationAudienceType.SPECIFIC_MEMBERS,
        memberIds: [memberAId, memberBId, memberCId],
      },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      category: NotificationCampaignCategory.ESSENTIAL,
      title: 'Important notice <script>bad()</script>',
      message: 'Hello everyone,\n\nPlease verify your bank details.',
      memberLinkPath: 'wallet',
      expectedRecipientCount: 3,
    })
    expect(sendRes.success).toBe(true)
    if (!sendRes.success) return
    const { campaignId } = sendRes.data
    createdCampaignIds.push(campaignId)
    expect(sendRes.data.recipientCount).toBe(3)
    expect(sendRes.data.enqueuedInAppCount).toBe(3)
    expect(sendRes.data.enqueuedEmailCount).toBe(3)

    // Verify per-recipient IN_APP links and escaped EMAIL HTML
    const rows = await prisma.notification.findMany({
      where: { campaignId },
      include: { recipient: { select: { email: true } } },
    })
    expect(rows).toHaveLength(6)
    const inAppRows = rows.filter((r) => r.channel === NotificationChannel.IN_APP)
    const emailRows = rows.filter((r) => r.channel === NotificationChannel.EMAIL)
    expect(inAppRows.every((r) => r.linkPath === `/dashboard/${r.recipientId}/wallet`)).toBe(true)
    expect(emailRows.every((r) => !r.body.includes('<script>'))).toBe(true)

    // Mock Resend so memberB's email fails while memberA and memberC succeed (and verify 1 recipient per send call)
    const sentToAddresses: string[][] = []
    const sendMock = vi.fn(async (payload: { to: string[] }) => {
      sentToAddresses.push(payload.to)
      if (payload.to[0].includes('member-b')) {
        return { data: null, error: { message: 'Temporary provider error for member-b@example.test', name: 'api_error' } }
      }
      return { data: { id: `re_${Math.random().toString(36).slice(2)}` }, error: null }
    })
    setResendClient({ emails: { send: sendMock } } as unknown as Resend)

    const dispatchRes = await dispatchNotificationEmails({ ids: emailRows.map((r) => r.id) })
    expect(dispatchRes.attempted).toBe(3)
    expect(dispatchRes.sent).toBe(2)
    expect(dispatchRes.failed).toBe(1)
    // Every provider call sent to exactly ONE address (never exposed shared recipient list)
    expect(sentToAddresses.every((list) => list.length === 1)).toBe(true)

    // Campaign detail surfaces both succeeded and failed recipient statuses independently
    const detail = await getCampaignDetailAction({ id: campaignId })
    expect(detail.success).toBe(true)
    if (!detail.success) return
    expect(detail.data.delivery.inAppDelivered).toBe(3)
    expect(detail.data.delivery.emailSent).toBe(2)
    expect(detail.data.delivery.emailFailed).toBe(1)

    const failedRow = detail.data.recipients.find(
      (r) => r.channel === NotificationChannel.EMAIL && r.status === NotificationStatus.FAILED,
    )
    expect(failedRow).toBeDefined()
    expect(failedRow!.recipientId).toBe(memberBId)
    expect(failedRow!.errorMsg).not.toContain('member-b@example.test') // redacted

    // Retry ONLY the failed recipient
    const retryMock = vi.fn(async () => ({ data: { id: 're_retry_ok' }, error: null }))
    setResendClient({ emails: { send: retryMock } } as unknown as Resend)
    const retryRes = await retryCampaignEmailAction({ campaignId, notificationId: failedRow!.id })
    expect(retryRes.success).toBe(true)
    expect(retryRes.success && retryRes.data.delivered).toBe(true)

    const afterRetry = await getCampaignDetailAction({ id: campaignId })
    expect(afterRetry.success && afterRetry.data.delivery.emailSent).toBe(3)
    expect(afterRetry.success && afterRetry.data.delivery.emailFailed).toBe(0)

    // Audit event records the initiating admin without leaking message body
    const audit = await prisma.auditEvent.findFirst({
      where: { entityType: 'NotificationCampaign', entityId: campaignId, action: 'NOTIFICATION_CAMPAIGN.SENT' },
    })
    expect(audit).not.toBeNull()
    expect(audit?.actorId).toBe(adminWithId)
    expect(JSON.stringify(audit?.metadata)).not.toContain('Please verify your bank details')
  })

  it('prevents duplicate reminders for the same underlying event via eventDedupeKey', async () => {
    sessionFor(adminWithId, UserRole.ADMIN)
    const key = `${prefix}-agm-reminder`

    const first = await sendCustomNotificationNowAction({
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberAId, memberBId] },
      channels: [NotificationChannel.IN_APP],
      title: 'AGM Reminder',
      message: 'Annual general meeting is next week.',
      eventDedupeKey: key,
    })
    expect(first.success).toBe(true)
    if (first.success) {
      createdCampaignIds.push(first.data.campaignId)
      expect(first.data.enqueuedInAppCount).toBe(2)
    }

    // Second campaign with overlapping memberB and new memberC under the same eventDedupeKey
    const second = await sendCustomNotificationNowAction({
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberBId, memberCId] },
      channels: [NotificationChannel.IN_APP],
      title: 'AGM Reminder',
      message: 'Annual general meeting is next week.',
      eventDedupeKey: key,
    })
    expect(second.success).toBe(true)
    if (second.success) {
      createdCampaignIds.push(second.data.campaignId)
      // memberB was already notified for this event key; only memberC gets a new row
      expect(second.data.enqueuedInAppCount).toBe(1)
    }

    const totalForB = await prisma.notification.count({
      where: { recipientId: memberBId, dedupeKey: `campaign-event:${key}` },
    })
    expect(totalForB).toBe(1)
  })

  it('does not dispatch scheduled campaigns before scheduledFor, allows cancellation, and dispatches due ones idempotently', async () => {
    sessionFor(adminWithId, UserRole.ADMIN)

    // Rejects scheduling in the past
    const past = await scheduleCustomNotificationAction({
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberAId] },
      channels: [NotificationChannel.IN_APP],
      title: 'Past schedule',
      message: 'Should fail validation.',
      scheduledFor: new Date(Date.now() - 60_000).toISOString(),
    })
    expect(past.success).toBe(false)

    const scheduledAt = new Date(Date.now() + 2 * 3_600_000)

    // Schedule campaign 1 (will be cancelled before dispatch)
    const sched1 = await scheduleCustomNotificationAction({
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberAId] },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: 'Cancelled announcement',
      message: 'This scheduled message will be cancelled before it sends.',
      scheduledFor: scheduledAt.toISOString(),
    })
    expect(sched1.success).toBe(true)
    if (!sched1.success) return
    createdCampaignIds.push(sched1.data.campaignId)

    // Schedule campaign 2 (will remain scheduled and dispatch when due)
    const sched2 = await scheduleCustomNotificationAction({
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberBId, memberCId] },
      channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
      title: 'Scheduled announcement',
      message: 'This message should send when its scheduled time arrives.',
      scheduledFor: scheduledAt.toISOString(),
    })
    expect(sched2.success).toBe(true)
    if (!sched2.success) return
    createdCampaignIds.push(sched2.data.campaignId)

    // Before scheduledFor: zero notifications exist and running the job dispatches neither
    expect(await prisma.notification.count({ where: { campaignId: { in: [sched1.data.campaignId, sched2.data.campaignId] } } })).toBe(0)
    const earlyRun = await runScheduledCampaignsJob({ now: new Date(scheduledAt.getTime() - 60_000) })
    expect(earlyRun.dispatched).toBe(0)
    expect(await prisma.notification.count({ where: { campaignId: { in: [sched1.data.campaignId, sched2.data.campaignId] } } })).toBe(0)

    // Cancel campaign 1 before dispatch
    const cancelRes = await cancelScheduledCampaignAction({
      campaignId: sched1.data.campaignId,
      reason: 'Meeting postponed',
    })
    expect(cancelRes.success).toBe(true)

    // Cancelling again fails with CANNOT_CANCEL_CAMPAIGN
    const cancelAgain = await cancelScheduledCampaignAction({ campaignId: sched1.data.campaignId })
    expect(cancelAgain.success).toBe(false)
    expect(!cancelAgain.success && cancelAgain.code).toBe('CANNOT_CANCEL_CAMPAIGN')

    // At scheduledAt + 1 min: job dispatches ONLY campaign 2; campaign 1 stays CANCELLED with 0 rows
    const dueRun = await runScheduledCampaignsJob({ now: new Date(scheduledAt.getTime() + 60_000) })
    expect(dueRun.dispatched).toBe(1)

    const c1 = await prisma.notificationCampaign.findUniqueOrThrow({ where: { id: sched1.data.campaignId } })
    expect(c1.status).toBe(NotificationCampaignStatus.CANCELLED)
    expect(await prisma.notification.count({ where: { campaignId: sched1.data.campaignId } })).toBe(0)

    const c2 = await prisma.notificationCampaign.findUniqueOrThrow({ where: { id: sched2.data.campaignId } })
    expect(c2.status).toBe(NotificationCampaignStatus.SENT)
    expect(c2.recipientCount).toBe(2)
    expect(c2.enqueuedInAppCount).toBe(2)
    expect(c2.enqueuedEmailCount).toBe(2)
    expect(await prisma.notification.count({ where: { campaignId: sched2.data.campaignId } })).toBe(4)

    // Re-running the job is idempotent (0 newly dispatched, 0 duplicate rows)
    const rerun = await runScheduledCampaignsJob({ now: new Date(scheduledAt.getTime() + 120_000) })
    expect(rerun.dispatched).toBe(0)
    expect(await prisma.notification.count({ where: { campaignId: sched2.data.campaignId } })).toBe(4)

    // Cannot cancel an already-sent campaign
    const cancelSent = await cancelScheduledCampaignAction({ campaignId: sched2.data.campaignId })
    expect(cancelSent.success).toBe(false)
    expect(!cancelSent.success && cancelSent.code).toBe('CANNOT_CANCEL_CAMPAIGN')
  })

  it('resumes a campaign left in DISPATCHING by an interrupted send without duplicating rows', async () => {
    const campaign = await prisma.notificationCampaign.create({
      data: {
        status: NotificationCampaignStatus.DISPATCHING,
        audienceType: NotificationAudienceType.SPECIFIC_MEMBERS,
        audienceParams: { memberIds: [memberBId, memberCId] },
        channels: [NotificationChannel.IN_APP],
        title: 'Interrupted announcement',
        message: 'This send was interrupted half-way through.',
        recipientCount: 2,
        createdById: adminWithId,
      },
    })
    createdCampaignIds.push(campaign.id)
    // The interrupted attempt had already written memberB's row.
    await prisma.notification.create({
      data: {
        type: NotificationEventType.ADMIN_BROADCAST,
        channel: NotificationChannel.IN_APP,
        status: NotificationStatus.DELIVERED,
        recipientId: memberBId,
        title: campaign.title,
        body: campaign.message,
        dedupeKey: `campaign:${campaign.id}`,
        campaignId: campaign.id,
      },
    })

    // Fresh DISPATCHING (another request is still working on it) is left alone.
    await runScheduledCampaignsJob({ now: new Date() })
    expect((await prisma.notificationCampaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe(
      NotificationCampaignStatus.DISPATCHING,
    )

    await prisma.$executeRaw`UPDATE notification_campaigns SET "updatedAt" = now() - interval '2 hours' WHERE id = ${campaign.id}`
    await runScheduledCampaignsJob({ now: new Date() })

    const after = await prisma.notificationCampaign.findUniqueOrThrow({ where: { id: campaign.id } })
    expect(after.status).toBe(NotificationCampaignStatus.SENT)
    expect(after.enqueuedInAppCount).toBe(2)
    const rows = await prisma.notification.findMany({ where: { campaignId: campaign.id } })
    expect(rows.map((r) => r.recipientId).sort()).toEqual([memberBId, memberCId].sort())
  })

  it('sends a test email to the acting admin and supports reusable POLICY_UPDATE bulk pipeline for P4-07', async () => {
    sessionFor(adminWithId, UserRole.ADMIN)
    const sendMock = vi.fn(async (payload: { subject: string }) => {
      void payload
      return { data: { id: 're_test_1' }, error: null }
    })
    setResendClient({ emails: { send: sendMock } } as unknown as Resend)

    const testRes = await sendCustomNotificationTestAction({
      title: 'Draft announcement',
      message: 'Preview body for test email.',
      memberLinkPath: 'savings',
    })
    expect(testRes.success).toBe(true)
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0][0].subject).toContain('[Test]')

    // Reusable P4-07 bulk hook dispatches POLICY_UPDATE to active members (never staff)
    const bulkRes = await sendBulkMemberNotification({
      actor: { id: adminWithId, role: UserRole.ADMIN, permissions: new Set([AdminPermission.NOTIFICATIONS_MANAGE]) } as never,
      eventType: NotificationEventType.POLICY_UPDATE,
      title: 'Updated savings rates',
      message: 'New savings rates take effect next month. Existing agreements are unaffected.',
      eventDedupeKey: `${prefix}-policy-1`,
      audience: { type: NotificationAudienceType.SPECIFIC_MEMBERS, memberIds: [memberAId, ownerId] },
    })
    createdCampaignIds.push(bulkRes.campaignId)
    expect(bulkRes.recipientCount).toBe(1) // ownerId dropped
    const rows = await prisma.notification.findMany({ where: { campaignId: bulkRes.campaignId } })
    expect(rows.every((r) => r.type === NotificationEventType.POLICY_UPDATE && r.recipientId === memberAId)).toBe(true)
  })
})
