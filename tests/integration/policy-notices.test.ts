/**
 * P4-07 — Policy-update drafts and member announcements integration tests.
 *
 * Covers every requirement from Guide §P4-07 "How to test" and §1.1 authorisation matrix:
 * 1. Changing a loan rate and a savings rate in one session creates ONE draft with BOTH changes
 *    and sends nothing automatically; discarding closes it and the next edit opens a fresh draft.
 * 2. Authorisation matrix: unauthenticated, member, admin without POLICY_NOTICES_MANAGE (even with
 *    LOAN_SETTINGS_MANAGE / SAVINGS_MANAGE / NOTIFICATIONS_MANAGE) are refused on every action;
 *    admin with POLICY_NOTICES_MANAGE and OWNER are allowed.
 * 3. Editing copy (with concurrency check), test email to acting admin only, explicit confirmation
 *    guard, and sending via P4-05 bulk pipeline reaches every active member exactly once (email +
 *    in-app) and NEVER staff or inactive accounts.
 * 4. Existing active loans and ongoing savings plans retain their snapshotted rates regardless of
 *    rate revisions or announcements.
 * 5. Draft text containing HTML/script markup is escaped in email; per-recipient delivery failures
 *    are retried individually without double-sending to already-sent recipients.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mockSession = vi.hoisted(() => ({ session: null as unknown }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => mockSession.session) }))
vi.mock('@/models/members/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/models/members/actions')>()
  return { ...actual, getSessionHelper: vi.fn(async () => mockSession.session) }
})

import type { Resend } from 'resend'
import {
  AdminPermission,
  LoanStatus,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  PenaltyCapType,
  PolicyUpdateStatus,
  SavingsStatus,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import {
  dispatchNotificationEmails,
  setResendClient,
} from '@/features/notification'
import { sendBulkMemberNotification } from '@/features/notification/campaigns/campaign.service'
import { setLoanTermRate, setSavingsProductTermRates } from '@/lib/services/rate-policy.service'
import { subscribeToSavingsPlan } from '@/lib/services/savings.service'
import {
  discardPolicyUpdateDraftAction,
  getPolicyUpdateDraftAction,
  getPolicyUpdatesOverviewAction,
  previewPolicyUpdateDraftAction,
  regeneratePolicyUpdateDraftAction,
  retryPolicyUpdateEmailAction,
  sendPolicyUpdateDraftAction,
  sendPolicyUpdateTestAction,
  updatePolicyUpdateDraftAction,
} from '@/models/notifications/policy-notices'
import { getLoanTermRatesAction } from '@/models/admin/loanSettingsActions'
import { assertIsolatedTestDatabase } from '../support/test-db'
import { acquireSuiteLock, type SuiteLock } from '../support/suite-lock'

const prefix = `p407-${Date.now()}-${Math.floor(Math.random() * 10000)}`
let ownerId: string
let policyAdminId: string
let ratesOnlyAdminId: string
let notifOnlyAdminId: string
let memberAId: string
let memberBId: string
let inactiveMemberId: string
const createdUserIds: string[] = []
const createdProductIds: string[] = []
const createdSavingsIds: string[] = []
const createdLoanIds: string[] = []
const createdLoanRateIds: string[] = []
const createdDraftIds: string[] = []
const createdCampaignIds: string[] = []

function sessionFor(id: string, role: UserRole, email = `${prefix}-${id}@example.test`) {
  mockSession.session = { user: { id, role, email } }
}

async function clearOpenDrafts() {
  // Discard any unrelated open draft so this test starts with a clean slate without deleting other suites' history.
  await prisma.policyUpdateDraft.updateMany({
    where: { status: PolicyUpdateStatus.DRAFT },
    data: { status: PolicyUpdateStatus.DISCARDED, discardedAt: new Date(), discardReason: 'test-cleanup' },
  })
}

// Shares the single open PolicyUpdateDraft with rate-policies.test.ts (P2-05): run one at a time.
let draftLock: SuiteLock | null = null

beforeAll(async () => {
  assertIsolatedTestDatabase()
  draftLock = await acquireSuiteLock('policy-update-drafts')
  ownerId = (await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })).id

  const mkUser = async (
    tag: string,
    role: UserRole,
    opts: { isActive?: boolean; name?: string } = {},
  ) => {
    const u = await prisma.user.create({
      data: {
        email: `${prefix}-${tag}@example.test`,
        name: opts.name ?? `P407 ${tag}`,
        role,
        isActive: opts.isActive ?? true,
        mfaEnabled: role !== UserRole.USER,
      },
    })
    createdUserIds.push(u.id)
    return u.id
  }

  policyAdminId = await mkUser('policy-admin', UserRole.ADMIN)
  ratesOnlyAdminId = await mkUser('rate-editor-admin', UserRole.ADMIN)
  notifOnlyAdminId = await mkUser('notif-admin', UserRole.ADMIN)
  memberAId = await mkUser('member-a', UserRole.USER, { name: 'P407 Ada Member' })
  memberBId = await mkUser('member-b', UserRole.USER, { name: 'P407 Bola Member' })
  inactiveMemberId = await mkUser('inactive-member', UserRole.USER, { isActive: false })

  await prisma.adminPermissionGrant.createMany({
    data: [
      {
        adminUserId: policyAdminId,
        permission: AdminPermission.POLICY_NOTICES_MANAGE,
        grantedById: ownerId,
      },
      {
        adminUserId: ratesOnlyAdminId,
        permission: AdminPermission.LOAN_SETTINGS_MANAGE,
        grantedById: ownerId,
      },
      {
        adminUserId: ratesOnlyAdminId,
        permission: AdminPermission.SAVINGS_MANAGE,
        grantedById: ownerId,
      },
      {
        adminUserId: notifOnlyAdminId,
        permission: AdminPermission.NOTIFICATIONS_MANAGE,
        grantedById: ownerId,
      },
    ],
  })
}, 120_000)

beforeEach(async () => {
  setResendClient(null)
  mockSession.session = null
})

afterEach(() => {
  setResendClient(null)
  mockSession.session = null
})

afterAll(async () => {
  try {
    await cleanUpSuite()
  } finally {
    await draftLock?.release()
    await prisma.$disconnect()
  }
})

async function cleanUpSuite() {
  if (createdDraftIds.length > 0) {
    await prisma.policyUpdateDraft.deleteMany({ where: { id: { in: createdDraftIds } } })
  }
  if (createdCampaignIds.length > 0) {
    await prisma.notification.deleteMany({ where: { campaignId: { in: createdCampaignIds } } })
    await prisma.notificationCampaign.deleteMany({ where: { id: { in: createdCampaignIds } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.notification.deleteMany({ where: { recipientId: { in: createdUserIds } } })
    await prisma.notification.deleteMany({ where: { triggeredBy: { in: createdUserIds } } })
  }
  if (createdSavingsIds.length > 0) {
    await prisma.savingsPeriod.deleteMany({ where: { savingsId: { in: createdSavingsIds } } })
    await prisma.savings.deleteMany({ where: { id: { in: createdSavingsIds } } })
  }
  if (createdProductIds.length > 0) {
    await prisma.savingsProductTermRate.deleteMany({ where: { productId: { in: createdProductIds } } })
    await prisma.savingsProduct.deleteMany({ where: { id: { in: createdProductIds } } })
  }
  if (createdLoanIds.length > 0) {
    await prisma.loan.deleteMany({ where: { id: { in: createdLoanIds } } })
  }
  if (createdLoanRateIds.length > 0) {
    await prisma.loanTermRate.deleteMany({ where: { id: { in: createdLoanRateIds } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: createdUserIds } } })
    await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: createdUserIds } } })
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
  }
}

describe('P4-07 policy-update drafts and member announcements', () => {
  it('enforces POLICY_NOTICES_MANAGE across every action (authorisation matrix)', async () => {
    const fakeId = crypto.randomUUID()
    const callAll = async () => [
      await getPolicyUpdatesOverviewAction(),
      await getPolicyUpdateDraftAction({ id: fakeId }),
      await updatePolicyUpdateDraftAction({
        id: fakeId,
        title: 'Updated policy title',
        bodyText: 'Updated policy body copy for testing.',
      }),
      await regeneratePolicyUpdateDraftAction({ id: fakeId }),
      await previewPolicyUpdateDraftAction({ id: fakeId }),
      await sendPolicyUpdateTestAction({ id: fakeId }),
      await sendPolicyUpdateDraftAction({ id: fakeId, confirmed: true }),
      await discardPolicyUpdateDraftAction({ id: fakeId, reason: 'not needed' }),
      await retryPolicyUpdateEmailAction({ draftId: fakeId, notificationId: crypto.randomUUID() }),
    ]

    // 1. Unauthenticated
    mockSession.session = null
    for (const r of await callAll()) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('UNAUTHENTICATED')
    }

    // 2. Member account (USER)
    sessionFor(memberAId, UserRole.USER)
    for (const r of await callAll()) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('FORBIDDEN')
    }

    // 3. Admin with LOAN_SETTINGS_MANAGE + SAVINGS_MANAGE only (no POLICY_NOTICES_MANAGE)
    sessionFor(ratesOnlyAdminId, UserRole.ADMIN)
    for (const r of await callAll()) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('FORBIDDEN')
    }

    // 4. Admin with NOTIFICATIONS_MANAGE only (no POLICY_NOTICES_MANAGE)
    sessionFor(notifOnlyAdminId, UserRole.ADMIN)
    for (const r of await callAll()) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('FORBIDDEN')
    }

    // 5. Admin WITH POLICY_NOTICES_MANAGE and OWNER are allowed
    sessionFor(policyAdminId, UserRole.ADMIN)
    expect((await getPolicyUpdatesOverviewAction()).success).toBe(true)

    sessionFor(ownerId, UserRole.OWNER)
    expect((await getPolicyUpdatesOverviewAction()).success).toBe(true)
  })

  it('accumulates loan and savings rate changes into one draft without auto-sending, and closes it on discard', async () => {
    await clearOpenDrafts()
    const beforeNotifCount = await prisma.notification.count({
      where: { type: NotificationEventType.POLICY_UPDATE, recipientId: { in: [memberAId, memberBId] } },
    })

    // 1. Loan rate change (duration 9 months)
    const loanRate = await setLoanTermRate(ratesOnlyAdminId, {
      durationMonths: 9,
      monthlyInterestPercent: 4.5,
      latePenaltyDailyPercent: 0.6,
      penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      penaltyCapValue: 12,
      effectiveFrom: '2027-05-01',
    })
    createdLoanRateIds.push(loanRate.id)

    // 2. Savings product + rate change in the same session
    const product = await prisma.savingsProduct.create({
      data: {
        title: `P407 Flex Plan ${prefix}`,
        description: 'Test savings plan',
        type: SavingsType.REGULAR,
        icon: 'PiggyBank',
        createdBy: ratesOnlyAdminId,
      },
    })
    createdProductIds.push(product.id)

    await setSavingsProductTermRates(ratesOnlyAdminId, product.id, [
      { durationMonths: 6, ratePercent: 11.5 },
    ])

    // Exactly ONE open draft with BOTH changes
    const openDrafts = await prisma.policyUpdateDraft.findMany({
      where: { status: PolicyUpdateStatus.DRAFT },
    })
    expect(openDrafts).toHaveLength(1)
    const draft = openDrafts[0]
    createdDraftIds.push(draft.id)

    sessionFor(policyAdminId, UserRole.ADMIN)
    const detailRes = await getPolicyUpdateDraftAction({ id: draft.id })
    expect(detailRes.success).toBe(true)
    if (!detailRes.success) throw new Error('expected detail')

    expect(detailRes.data.changesCount).toBe(2)
    expect(detailRes.data.changes.map((c) => c.kind)).toEqual(['LOAN_RATE', 'SAVINGS_RATE'])
    expect(detailRes.data.bodyText).toContain('Loan 9 Months')
    expect(detailRes.data.bodyText).toContain(`P407 Flex Plan ${prefix} (6M)`)
    expect(detailRes.data.bodyText).toContain('2027-05-01')
    expect(detailRes.data.bodyText).toContain('not affected')

    // NOTHING was sent automatically
    const afterNotifCount = await prisma.notification.count({
      where: { type: NotificationEventType.POLICY_UPDATE, recipientId: { in: [memberAId, memberBId] } },
    })
    expect(afterNotifCount).toBe(beforeNotifCount)

    // Editing copy preserves manual edits when another change arrives, and enforces optimistic concurrency
    const editRes = await updatePolicyUpdateDraftAction({
      id: draft.id,
      title: 'Board Rate Update',
      bodyText: 'Custom edited announcement explaining the upcoming rate update.',
      expectedUpdatedAt: detailRes.data.updatedAt,
    })
    expect(editRes.success).toBe(true)

    const staleEdit = await updatePolicyUpdateDraftAction({
      id: draft.id,
      title: 'Stale title',
      bodyText: 'Stale edit should be refused.',
      expectedUpdatedAt: detailRes.data.updatedAt,
    })
    expect(staleEdit.success).toBe(false)
    expect(!staleEdit.success && staleEdit.code).toBe('STALE_STATE')

    // Another savings rate change appends to the same draft without wiping custom copy
    await setSavingsProductTermRates(ratesOnlyAdminId, product.id, [
      { durationMonths: 6, ratePercent: 13.0 },
    ])
    const afterAppend = await getPolicyUpdateDraftAction({ id: draft.id })
    expect(afterAppend.success && afterAppend.data.changesCount).toBe(3)
    expect(afterAppend.success && afterAppend.data.bodyText).toContain('Custom edited announcement')
    expect(afterAppend.success && afterAppend.data.bodyText).toContain('13%')

    // Regenerate copy cleanly rebuilds from all 3 changes
    const regen = await regeneratePolicyUpdateDraftAction({ id: draft.id })
    expect(regen.success).toBe(true)
    expect(regen.success && regen.data.bodyText).toContain('Loan 9 Months')

    // Discarding closes the draft without sending anything
    const discardRes = await discardPolicyUpdateDraftAction({
      id: draft.id,
      reason: 'Superseded by Q3 review',
    })
    expect(discardRes.success).toBe(true)

    const discarded = await prisma.policyUpdateDraft.findUniqueOrThrow({ where: { id: draft.id } })
    expect(discarded.status).toBe(PolicyUpdateStatus.DISCARDED)
    expect(discarded.discardedById).toBe(policyAdminId)
    expect(discarded.discardReason).toBe('Superseded by Q3 review')

    // Discarded draft cannot be sent or discarded again
    const sendDiscarded = await sendPolicyUpdateDraftAction({ id: draft.id, confirmed: true })
    expect(sendDiscarded.success).toBe(false)
    expect(!sendDiscarded.success && sendDiscarded.code).toBe('INVALID_STATE')

    // Next rate edit starts a fresh DRAFT
    await setSavingsProductTermRates(ratesOnlyAdminId, product.id, [
      { durationMonths: 6, ratePercent: 14.0 },
    ])
    const nextDraft = await prisma.policyUpdateDraft.findFirstOrThrow({
      where: { status: PolicyUpdateStatus.DRAFT },
    })
    createdDraftIds.push(nextDraft.id)
    expect(nextDraft.id).not.toBe(draft.id)
    await discardPolicyUpdateDraftAction({ id: nextDraft.id, reason: 'cleanup' })
  })

  it('sends once to active members (no staff), escapes HTML, preserves snapshotted terms, and retries failed emails per recipient without double-sending', async () => {
    await clearOpenDrafts()

    // 1. Existing loan & savings plan with snapshotted terms BEFORE any rate change
    const initialLoanRate = await setLoanTermRate(ratesOnlyAdminId, {
      durationMonths: 4,
      monthlyInterestPercent: 4.0,
      latePenaltyDailyPercent: 0.4,
      penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      penaltyCapValue: 8.0,
      effectiveFrom: '2026-01-01',
    })
    createdLoanRateIds.push(initialLoanRate.id)

    const existingLoan = await prisma.loan.create({
      data: {
        userId: memberAId,
        requestedAmount: 200000,
        approvedAmount: 200000,
        interestRate: 4.0,
        monthlyInterestRatePercent: 4.0,
        interestCalculationMethod: 'FLAT_MONTHLY_ON_ORIGINAL_PRINCIPAL',
        latePenaltyDailyPercent: 0.4,
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: 8.0,
        loanTermRateVersion: initialLoanRate.version,
        duration: 4,
        purpose: 'P407 snapshot check',
        status: LoanStatus.ACTIVE,
      },
    })
    createdLoanIds.push(existingLoan.id)

    const savingsProduct = await prisma.savingsProduct.create({
      data: {
        title: `P407 <script>alert(1)</script> Saver ${prefix}`,
        description: 'Plan with HTML characters in name',
        type: SavingsType.REGULAR,
        icon: 'PiggyBank',
        createdBy: ratesOnlyAdminId,
      },
    })
    createdProductIds.push(savingsProduct.id)

    await setSavingsProductTermRates(ratesOnlyAdminId, savingsProduct.id, [
      { durationMonths: 6, ratePercent: 10.0 },
    ])
    const existingSavings = await subscribeToSavingsPlan({
      memberId: memberAId,
      productId: savingsProduct.id,
      durationMonths: 6,
      targetAmount: 20000,
      frequency: 'MONTHLY',
    })
    createdSavingsIds.push(existingSavings.id)
    expect(Number(existingSavings.ratePercentSnapshot)).toBe(10.0)

    // Clear initial setup draft and make the real rate revisions to announce
    await clearOpenDrafts()

    const updatedLoanRate = await setLoanTermRate(ratesOnlyAdminId, {
      durationMonths: 4,
      monthlyInterestPercent: 5.5,
      latePenaltyDailyPercent: 0.75,
      penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      penaltyCapValue: 12.0,
      effectiveFrom: '2027-06-01',
    })
    createdLoanRateIds.push(updatedLoanRate.id)

    await setSavingsProductTermRates(ratesOnlyAdminId, savingsProduct.id, [
      { durationMonths: 6, ratePercent: 15.0 },
    ])

    const openDraft = await prisma.policyUpdateDraft.findFirstOrThrow({
      where: { status: PolicyUpdateStatus.DRAFT },
    })
    createdDraftIds.push(openDraft.id)

    sessionFor(policyAdminId, UserRole.ADMIN, `${prefix}-policy-admin@example.test`)

    // 2. Test email goes ONLY to the signed-in admin
    const testSendMock = vi.fn(async (payload: { to: string | string[]; subject: string; html: string }) => {
      void payload
      return { data: { id: `re_test_${prefix}` }, error: null }
    })
    setResendClient({ emails: { send: testSendMock } } as unknown as Resend)

    const testRes = await sendPolicyUpdateTestAction({ id: openDraft.id })
    expect(testRes.success).toBe(true)
    expect(testSendMock).toHaveBeenCalledTimes(1)
    expect([testSendMock.mock.calls[0][0].to].flat()).toEqual([`${prefix}-policy-admin@example.test`])
    expect(testSendMock.mock.calls[0][0].subject).toContain('[Test]')
    expect(testSendMock.mock.calls[0][0].html).not.toContain('<script>')
    expect(testSendMock.mock.calls[0][0].html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')

    // 3. Preview count and confirmation guards
    const previewRes = await previewPolicyUpdateDraftAction({ id: openDraft.id })
    expect(previewRes.success).toBe(true)
    if (!previewRes.success) throw new Error('expected preview')
    const expectedCount = previewRes.data.recipientCount
    expect(expectedCount).toBeGreaterThanOrEqual(2)

    const unconfirmed = await sendPolicyUpdateDraftAction({
      id: openDraft.id,
      confirmed: false,
      expectedRecipientCount: expectedCount,
    })
    expect(unconfirmed.success).toBe(false)
    expect(!unconfirmed.success && unconfirmed.code).toBe('CONFIRMATION_REQUIRED')

    const mismatch = await sendPolicyUpdateDraftAction({
      id: openDraft.id,
      confirmed: true,
      expectedRecipientCount: expectedCount + 99,
    })
    expect(mismatch.success).toBe(false)
    expect(!mismatch.success && mismatch.code).toBe('AUDIENCE_CHANGED')

    // 4. Explicit send to all active members (with HTML injection payload added to bodyText)
    const editedBody = `${openDraft.bodyText}\n\nExtra <img src=x onerror=alert(1)> note.`
    const sendRes = await sendPolicyUpdateDraftAction({
      id: openDraft.id,
      title: 'Q2 Policy & Rate Revision <b>2027</b>',
      bodyText: editedBody,
      confirmed: true,
      expectedRecipientCount: expectedCount,
    })
    expect(sendRes.success).toBe(true)
    if (!sendRes.success) throw new Error('expected send success')
    createdCampaignIds.push(sendRes.data.campaignId)

    expect(sendRes.data.recipientCount).toBe(expectedCount)
    expect(sendRes.data.enqueuedInAppCount).toBe(expectedCount)
    expect(sendRes.data.enqueuedEmailCount).toBe(expectedCount)

    // Draft is now SENT with full metadata
    const sentDraft = await prisma.policyUpdateDraft.findUniqueOrThrow({ where: { id: openDraft.id } })
    expect(sentDraft.status).toBe(PolicyUpdateStatus.SENT)
    expect(sentDraft.sentById).toBe(policyAdminId)
    expect(sentDraft.sentAt).not.toBeNull()
    expect(sentDraft.recipientCount).toBe(expectedCount)
    expect(sentDraft.campaignId).toBe(sendRes.data.campaignId)
    expect(sentDraft.bodyHtml).not.toContain('<script>')
    expect(sentDraft.bodyHtml).not.toContain('<img')
    expect(sentDraft.bodyHtml).toContain('&lt;img src=x onerror=alert(1)&gt;')

    // Every active member received exactly 1 EMAIL + 1 IN_APP; NO staff or inactive member received any
    const campaignRows = await prisma.notification.findMany({
      where: { campaignId: sendRes.data.campaignId },
      include: { recipient: { select: { id: true, role: true, isActive: true, email: true } } },
    })
    expect(campaignRows.every((r) => r.type === NotificationEventType.POLICY_UPDATE)).toBe(true)
    expect(campaignRows.every((r) => r.recipient.role === UserRole.USER && r.recipient.isActive)).toBe(true)
    expect(campaignRows.some((r) => r.recipientId === ownerId)).toBe(false)
    expect(campaignRows.some((r) => r.recipientId === policyAdminId)).toBe(false)
    expect(campaignRows.some((r) => r.recipientId === ratesOnlyAdminId)).toBe(false)
    expect(campaignRows.some((r) => r.recipientId === inactiveMemberId)).toBe(false)

    const memberARows = campaignRows.filter((r) => r.recipientId === memberAId)
    const memberBRows = campaignRows.filter((r) => r.recipientId === memberBId)
    expect(memberARows.map((r) => r.channel).sort()).toEqual([NotificationChannel.EMAIL, NotificationChannel.IN_APP])
    expect(memberBRows.map((r) => r.channel).sort()).toEqual([NotificationChannel.EMAIL, NotificationChannel.IN_APP])

    // Email body uses the policy-update template and escapes all HTML/script content
    const emailA = memberARows.find((r) => r.channel === NotificationChannel.EMAIL)!
    const emailB = memberBRows.find((r) => r.channel === NotificationChannel.EMAIL)!
    expect(emailA.templateId).not.toBeNull()
    expect(emailA.templateVersionId).not.toBeNull()
    expect(emailA.body).not.toContain('<script>')
    expect(emailA.body).not.toContain('<img')
    expect(emailA.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(emailA.body).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(emailA.body).toContain('Dear P407 Ada Member,')

    // Re-sending the same draft is refused, and DB dedupeKey prevents duplicates even at the service layer
    const doubleSend = await sendPolicyUpdateDraftAction({
      id: openDraft.id,
      confirmed: true,
      expectedRecipientCount: expectedCount,
    })
    expect(doubleSend.success).toBe(false)
    expect(!doubleSend.success && doubleSend.code).toBe('INVALID_STATE')

    const dedupeCheck = await sendBulkMemberNotification({
      actor: { id: policyAdminId, role: UserRole.ADMIN, permissions: new Set([AdminPermission.POLICY_NOTICES_MANAGE]) } as never,
      eventType: NotificationEventType.POLICY_UPDATE,
      title: 'Duplicate attempt',
      message: 'Should be skipped by dedupeKey.',
      eventDedupeKey: `policy-update:${openDraft.id}`,
      audience: { type: 'SPECIFIC_MEMBERS', memberIds: [memberAId, memberBId] } as never,
    })
    createdCampaignIds.push(dedupeCheck.campaignId)
    expect(dedupeCheck.enqueuedEmailCount).toBe(0)
    expect(dedupeCheck.enqueuedInAppCount).toBe(0)

    // 5. Per-recipient failure & retry without double-sending
    const deliveredEmails: string[] = []
    let failMemberB = true
    const dispatchMock = vi.fn(async (payload: { to: string | string[] }) => {
      const to = [payload.to].flat()[0]
      if (failMemberB && to === `${prefix}-member-b@example.test`) {
        return { data: null, error: { message: 'Temporary provider error', name: 'application_error' } }
      }
      deliveredEmails.push(to)
      return { data: { id: `re_ok_${deliveredEmails.length}` }, error: null }
    })
    setResendClient({ emails: { send: dispatchMock } } as unknown as Resend)

    await dispatchNotificationEmails({ ids: [emailA.id, emailB.id] })
    const afterFirstA = await prisma.notification.findUniqueOrThrow({ where: { id: emailA.id } })
    const afterFirstB = await prisma.notification.findUniqueOrThrow({ where: { id: emailB.id } })
    expect(afterFirstA.status).toBe(NotificationStatus.SENT)
    expect(afterFirstA.attemptCount).toBe(1)
    expect(afterFirstB.status).toBe(NotificationStatus.FAILED)
    expect(afterFirstB.attemptCount).toBe(1)
    expect(deliveredEmails).toEqual([`${prefix}-member-a@example.test`])

    // Retrying Member B succeeds and does NOT re-send Member A
    failMemberB = false
    const retryRes = await retryPolicyUpdateEmailAction({
      draftId: openDraft.id,
      notificationId: emailB.id,
    })
    expect(retryRes.success).toBe(true)

    const afterRetryA = await prisma.notification.findUniqueOrThrow({ where: { id: emailA.id } })
    const afterRetryB = await prisma.notification.findUniqueOrThrow({ where: { id: emailB.id } })
    expect(afterRetryA.attemptCount).toBe(1) // Member A was never re-sent
    expect(afterRetryB.status).toBe(NotificationStatus.SENT)
    expect(afterRetryB.attemptCount).toBe(2)
    expect(deliveredEmails).toEqual([
      `${prefix}-member-a@example.test`,
      `${prefix}-member-b@example.test`,
    ])

    // 6. Existing loan and savings plan kept their original snapshotted terms
    const reloadedLoan = await prisma.loan.findUniqueOrThrow({ where: { id: existingLoan.id } })
    expect(Number(reloadedLoan.monthlyInterestRatePercent)).toBe(4.0)
    expect(Number(reloadedLoan.latePenaltyDailyPercent)).toBe(0.4)
    expect(Number(reloadedLoan.penaltyCapValue)).toBe(8.0)

    const reloadedSavings = await prisma.savings.findUniqueOrThrow({ where: { id: existingSavings.id } })
    expect(Number(reloadedSavings.ratePercentSnapshot)).toBe(10.0)
    expect(reloadedSavings.status).toBe(SavingsStatus.PENDING)

    // Audit trail recorded DRAFTED and SENT
    const audits = await prisma.auditEvent.findMany({
      where: { entityType: 'PolicyUpdateDraft', entityId: openDraft.id },
      select: { action: true },
    })
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(['POLICY_NOTICE.DRAFTED', 'POLICY_NOTICE.TEST_SENT', 'POLICY_NOTICE.SENT']),
    )
  })

  it('refuses to send a draft that changed after it was reviewed, so a late rate change is never dropped', async () => {
    await clearOpenDrafts()

    const product = await prisma.savingsProduct.create({
      data: {
        title: `P407 Stale Plan ${prefix}`,
        description: 'Test savings plan',
        type: SavingsType.REGULAR,
        icon: 'PiggyBank',
        createdBy: ratesOnlyAdminId,
      },
    })
    createdProductIds.push(product.id)

    await setSavingsProductTermRates(ratesOnlyAdminId, product.id, [{ durationMonths: 3, ratePercent: 9.0 }])
    const draft = await prisma.policyUpdateDraft.findFirstOrThrow({ where: { status: PolicyUpdateStatus.DRAFT } })
    createdDraftIds.push(draft.id)

    // The admin opens the draft (and its preview) ...
    sessionFor(policyAdminId, UserRole.ADMIN)
    const reviewed = await getPolicyUpdateDraftAction({ id: draft.id })
    if (!reviewed.success) throw new Error('expected detail')
    const previewRes = await previewPolicyUpdateDraftAction({ id: draft.id })
    if (!previewRes.success) throw new Error('expected preview')

    // ... while another admin changes a rate, which lands on the same open draft.
    await setSavingsProductTermRates(ratesOnlyAdminId, product.id, [
      { durationMonths: 3, ratePercent: 9.0 },
      { durationMonths: 12, ratePercent: 12.5 },
    ])

    const beforeCount = await prisma.notification.count({
      where: { type: NotificationEventType.POLICY_UPDATE, recipientId: { in: [memberAId, memberBId] } },
    })

    // Sending the copy the admin reviewed (which lacks the 12-month change) is refused.
    const staleSend = await sendPolicyUpdateDraftAction({
      id: draft.id,
      title: reviewed.data.title,
      bodyText: reviewed.data.bodyText,
      confirmed: true,
      // No recipient count: other suites add active members in parallel, and that check would refuse
      // first (AUDIENCE_CHANGED). This send must be refused for the draft change alone.
      expectedUpdatedAt: reviewed.data.updatedAt,
    })
    expect(staleSend.success).toBe(false)
    if (staleSend.success) throw new Error('expected refusal')
    expect(staleSend.code).toBe('STALE_STATE')

    const stillOpen = await prisma.policyUpdateDraft.findUniqueOrThrow({ where: { id: draft.id } })
    expect(stillOpen.status).toBe(PolicyUpdateStatus.DRAFT)
    expect(stillOpen.sentAt).toBeNull()
    expect(stillOpen.bodyText).toContain(`P407 Stale Plan ${prefix} (12M)`)
    const afterCount = await prisma.notification.count({
      where: { type: NotificationEventType.POLICY_UPDATE, recipientId: { in: [memberAId, memberBId] } },
    })
    expect(afterCount).toBe(beforeCount)

    // A discarded draft cannot be sent either, and nothing goes out.
    const discardRes = await discardPolicyUpdateDraftAction({ id: draft.id, reason: 'superseded' })
    expect(discardRes.success).toBe(true)
    const afterDiscard = await sendPolicyUpdateDraftAction({ id: draft.id, confirmed: true })
    expect(afterDiscard.success).toBe(false)
  })

  it('loan settings read action is staff-only (LOAN_SETTINGS_MANAGE) and never creates rates', async () => {
    mockSession.session = null
    const anon = await getLoanTermRatesAction()
    expect(anon.success).toBe(false)
    expect(!anon.success && anon.code).toBe('UNAUTHENTICATED')

    sessionFor(memberAId, UserRole.USER)
    const asMember = await getLoanTermRatesAction()
    expect(asMember.success).toBe(false)
    expect(!asMember.success && asMember.code).toBe('FORBIDDEN')

    sessionFor(notifOnlyAdminId, UserRole.ADMIN)
    const asOtherAdmin = await getLoanTermRatesAction()
    expect(asOtherAdmin.success).toBe(false)
    expect(!asOtherAdmin.success && asOtherAdmin.code).toBe('FORBIDDEN')

    sessionFor(ratesOnlyAdminId, UserRole.ADMIN)
    const asRatesAdmin = await getLoanTermRatesAction()
    expect(asRatesAdmin.success).toBe(true)

    // Reading never writes rate rows on anyone's behalf.
    const createdByCallers = await prisma.loanTermRate.count({
      where: { createdById: { in: [memberAId, notifOnlyAdminId] } },
    })
    expect(createdByCallers).toBe(0)
  })
})
