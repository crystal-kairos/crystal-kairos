/**
 * P4-03 — administrator email-template editor (guide "How to test"):
 * - templates validate required variables and reject unknown variables;
 * - values containing HTML/script markup are escaped;
 * - preview and sent content match the selected version;
 * - an admin without NOTIFICATIONS_MANAGE cannot edit, assign or send templates;
 * - sent messages keep their original body when the template is edited later.
 * Uses POLICY_UPDATE (no sender yet) for assignments so parallel suites are not affected.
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
import { enqueueNotifications, setResendClient } from '@/features/notification'
import { sendAccountEmail } from '@/features/notification/templates/template.service'
import { renderEmailTemplate } from '@/features/notification/templates/renderer'
import { getAppBaseUrl } from '@/features/notification/templates/notification-email'
import { SYSTEM_TEMPLATES } from '@/features/notification/templates/system/defaults'
import {
  assignTemplateAction,
  createTemplateAction,
  deleteTemplateAction,
  duplicateTemplateAction,
  getTemplateAction,
  getTemplatesOverviewAction,
  previewTemplateAction,
  saveTemplateAction,
  sendTemplateTestAction,
} from '@/models/notifications/templates'

const EVENT = NotificationEventType.POLICY_UPDATE
const prefix = `p403-${Date.now()}`
let ownerId: string
let member: string
let adminWith: string
let adminWithout: string
const templateIds: string[] = []

function sessionFor(id: string, role: UserRole) {
  mockSession.session = { user: { id, role, email: `${id}@example.test` } }
}

function content(text: string) {
  return {
    subject: '{{title}} · ' + text,
    previewText: 'Preview {{title}}',
    blocks: [
      { type: 'heading', text: text },
      { type: 'paragraph', text: 'Dear {{recipientName}},\n\n{{message}}' },
      { type: 'button', label: 'Open', url: '{{actionUrl}}' },
    ],
  }
}

beforeAll(async () => {
  ownerId = (await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })).id
  const mk = (tag: string, role: UserRole, name = `P403 ${tag}`) =>
    prisma.user.create({ data: { email: `${prefix}-${tag}@example.test`, name, role, mfaEnabled: role !== UserRole.USER } })
  member = (await mk('member', UserRole.USER, 'Ada <script>alert(1)</script>')).id
  adminWith = (await mk('admin-with', UserRole.ADMIN)).id
  adminWithout = (await mk('admin-without', UserRole.ADMIN)).id
  await prisma.adminPermissionGrant.create({
    data: { adminUserId: adminWith, permission: AdminPermission.NOTIFICATIONS_MANAGE, grantedById: ownerId },
  })
})

afterEach(() => {
  setResendClient(null)
  mockSession.session = null
})

afterAll(async () => {
  const ids = [member, adminWith, adminWithout]
  await prisma.notificationTemplateAssignment.deleteMany({ where: { templateId: { in: templateIds } } })
  await prisma.notification.deleteMany({ where: { OR: [{ recipientId: { in: ids } }, { templateId: { in: templateIds } }] } })
  await prisma.notificationTemplateVersion.deleteMany({ where: { templateId: { in: templateIds } } })
  await prisma.notificationTemplate.deleteMany({ where: { id: { in: templateIds } } })
  await prisma.auditEvent.deleteMany({ where: { actorId: { in: ids } } })
  await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

describe('P4-03 email templates', () => {
  it('refuses every template action to an admin without NOTIFICATIONS_MANAGE', async () => {
    sessionFor(adminWithout, UserRole.ADMIN)
    const results = await Promise.all([
      getTemplatesOverviewAction(),
      createTemplateAction({ name: `${prefix} nope`, eventType: EVENT, content: content('x') }),
      saveTemplateAction({ id: crypto.randomUUID(), expectedVersion: 1, content: content('x') }),
      assignTemplateAction({ eventType: EVENT, templateId: null }),
      sendTemplateTestAction({ id: crypto.randomUUID() }),
      deleteTemplateAction({ id: crypto.randomUUID() }),
      previewTemplateAction({ eventType: EVENT, content: content('x') }),
    ])
    for (const r of results) {
      expect(r.success).toBe(false)
      expect(!r.success && r.code).toBe('FORBIDDEN')
    }
    sessionFor(member, UserRole.USER)
    expect((await getTemplatesOverviewAction()).success).toBe(false)
  })

  it('stores the system templates once and protects them from deletion', async () => {
    sessionFor(adminWith, UserRole.ADMIN)
    const first = await getTemplatesOverviewAction()
    await getTemplatesOverviewAction()
    expect(first.success).toBe(true)
    const keys = Object.keys(SYSTEM_TEMPLATES)
    expect(await prisma.notificationTemplate.count({ where: { systemKey: { in: keys } } })).toBe(keys.length)
    const standard = await prisma.notificationTemplate.findUniqueOrThrow({ where: { systemKey: 'standard' } })
    const del = await deleteTemplateAction({ id: standard.id })
    expect(!del.success && del.code).toBe('SYSTEM_TEMPLATE_PROTECTED')
    const approved = await prisma.notificationTemplate.findUniqueOrThrow({ where: { systemKey: 'membership-approved' } })
    const dup = await duplicateTemplateAction({ id: approved.id, name: `${prefix} approved copy` })
    expect(!dup.success && dup.code).toBe('CANNOT_DUPLICATE_ACCOUNT_EMAIL')
  })

  it('validates variables on create and save (unknown rejected, required enforced)', async () => {
    sessionFor(adminWith, UserRole.ADMIN)
    const unknown = await createTemplateAction({
      name: `${prefix} bad`,
      eventType: EVENT,
      content: { subject: 'x', blocks: [{ type: 'paragraph', text: '{{message}} {{user}}' }] },
    })
    expect(!unknown.success && unknown.code).toBe('INVALID_TEMPLATE')
    expect(!unknown.success && unknown.fieldErrors?.template?.join(' ')).toContain('unsupported variable {{user}}')
    const missing = await createTemplateAction({
      name: `${prefix} bad2`,
      eventType: EVENT,
      content: { subject: 'x', blocks: [{ type: 'paragraph', text: 'Hello' }] },
    })
    expect(!missing.success && missing.fieldErrors?.template?.join(' ')).toContain('{{message}}')
    const preview = await previewTemplateAction({ eventType: EVENT, content: { subject: 'x', blocks: [{ type: 'paragraph', text: '{{nope}}' }] } })
    expect(preview.success && preview.data.rendered).toBeNull()
    expect(preview.success && preview.data.errors.length).toBeGreaterThan(0)
  })

  it('assigns a template; sent emails match the version preview and keep their body after an edit', async () => {
    sessionFor(adminWith, UserRole.ADMIN)
    const created = await createTemplateAction({ name: `${prefix} policy`, eventType: EVENT, content: content('Version one') })
    expect(created.success).toBe(true)
    const id = created.success ? created.data.id : ''
    templateIds.push(id)

    // A template made for another event cannot be chosen for this one.
    const wrong = await assignTemplateAction({ eventType: NotificationEventType.PAYMENT_CONFIRMED, templateId: id })
    expect(!wrong.success && wrong.code).toBe('TEMPLATE_EVENT_MISMATCH')
    expect((await assignTemplateAction({ eventType: EVENT, templateId: id })).success).toBe(true)
    // An assigned template cannot be deleted.
    const inUse = await deleteTemplateAction({ id })
    expect(!inUse.success && inUse.code).toBe('TEMPLATE_IN_USE')

    const input = {
      event: EVENT,
      recipientIds: [member],
      title: 'New <b>rates</b>',
      message: 'Rates change on 1 Jan.\n\n<script>alert(1)</script>',
      link: { member: 'loans' },
      dedupeKey: `${prefix}-v1`,
    }
    const r1 = await enqueueNotifications(prisma, input)
    const sent1 = await prisma.notification.findUniqueOrThrow({ where: { id: r1.emailIds[0] } })
    const v1 = await prisma.notificationTemplateVersion.findUniqueOrThrow({ where: { templateId_version: { templateId: id, version: 1 } } })
    expect(sent1.templateId).toBe(id)
    expect(sent1.templateVersionId).toBe(v1.id)
    expect(sent1.subject).toBe('New <b>rates</b> · Version one') // subject is plain text, not HTML
    expect(sent1.body).toContain('Version one')
    expect(sent1.body).toContain('Dear Ada &lt;script&gt;alert(1)&lt;/script&gt;,')
    expect(sent1.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(sent1.body).not.toContain('<script>')
    expect(sent1.body).toContain(`href="${getAppBaseUrl()}/dashboard/${member}/loans"`)

    // The selected version rendered with the same variables equals what was sent.
    const appUrl = getAppBaseUrl()
    const same = renderEmailTemplate(
      { subject: v1.subject, previewText: v1.previewText, blocks: v1.blocks as never },
      {
        recipientName: 'Ada <script>alert(1)</script>',
        title: input.title,
        message: input.message,
        actionUrl: `${appUrl}/dashboard/${member}/loans`,
        eventLabel: 'Policy update',
        inAppNotice: 'You can also see this message under Notifications when you sign in.',
        appUrl,
      },
      { appUrl },
    )
    expect(same.html).toBe(sent1.body)
    expect(same.subject).toBe(sent1.subject)
    // The editor's revision preview renders that same version (with sample data).
    const pv = await previewTemplateAction({ templateId: id, versionId: v1.id })
    expect(pv.success && pv.data.version).toBe(1)
    expect(pv.success && pv.data.rendered?.html).toContain('Version one')

    // A stale save is refused; a fresh one creates revision 2.
    const stale = await saveTemplateAction({ id, expectedVersion: 0, content: content('Stale') })
    expect(!stale.success && stale.code).toBe('STALE_STATE')
    const saved = await saveTemplateAction({ id, expectedVersion: 1, content: content('Version two') })
    expect(saved.success && saved.data.version).toBe(2)
    const detail = await getTemplateAction({ id })
    expect(detail.success && detail.data.versions.map((v) => v.version)).toEqual([2, 1])

    const r2 = await enqueueNotifications(prisma, { ...input, dedupeKey: `${prefix}-v2` })
    const sent2 = await prisma.notification.findUniqueOrThrow({ where: { id: r2.emailIds[0] } })
    expect(sent2.body).toContain('Version two')
    const again1 = await prisma.notification.findUniqueOrThrow({ where: { id: sent1.id } })
    expect(again1.body).toBe(sent1.body) // already-sent message unchanged
    expect(again1.templateVersionId).toBe(v1.id)

    // Back to the default: the standard layout is used again.
    expect((await assignTemplateAction({ eventType: EVENT, templateId: null })).success).toBe(true)
    const r3 = await enqueueNotifications(prisma, { ...input, dedupeKey: `${prefix}-v3` })
    const sent3 = await prisma.notification.findUniqueOrThrow({ where: { id: r3.emailIds[0] } })
    expect(sent3.body).not.toContain('Version two')
    expect(sent3.body).toContain('Open in Crystal Kairos')

    // Now it can be deleted; it leaves the list but the sent rows keep their revision.
    expect((await deleteTemplateAction({ id })).success).toBe(true)
    const overview = await getTemplatesOverviewAction()
    expect(overview.success && overview.data.templates.some((t) => t.id === id)).toBe(false)
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: sent1.id } })).templateVersionId).toBe(v1.id)

    const audits = await prisma.auditEvent.findMany({ where: { entityId: id }, select: { action: true } })
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'NOTIFICATION_TEMPLATE.CREATED',
        'NOTIFICATION_TEMPLATE.ASSIGNED',
        'NOTIFICATION_TEMPLATE.UPDATED',
        'NOTIFICATION_TEMPLATE.DELETED',
      ]),
    )
  })

  it('a general template can be duplicated and assigned; unknown sender variables fall back to the built-in layout', async () => {
    sessionFor(adminWith, UserRole.ADMIN)
    const standard = await prisma.notificationTemplate.findUniqueOrThrow({ where: { systemKey: 'standard' } })
    const dup = await duplicateTemplateAction({ id: standard.id, name: `${prefix} general` })
    expect(dup.success).toBe(true)
    const id = dup.success ? dup.data.id : ''
    templateIds.push(id)
    expect((await prisma.notificationTemplate.findUniqueOrThrow({ where: { id } })).isSystem).toBe(false)
    expect((await assignTemplateAction({ eventType: EVENT, templateId: id })).success).toBe(true)

    const res = await enqueueNotifications(prisma, {
      event: EVENT,
      recipientIds: [member],
      title: 'Policy',
      message: 'Text',
      dedupeKey: `${prefix}-unknown-var`,
      variables: { passwordHash: 'x' },
    })
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: res.emailIds[0] } })
    expect(row.templateVersionId).toBeNull()
    expect(row.body).toContain('Text')
    expect(row.body).not.toContain('passwordHash')
    await assignTemplateAction({ eventType: EVENT, templateId: null })
  })

  it('sends a test only to the signed-in staff member, rendered with sample data', async () => {
    sessionFor(adminWith, UserRole.ADMIN)
    const send = vi.fn(async () => ({ data: { id: `msg_${prefix}` }, error: null }))
    setResendClient({ emails: { send } } as unknown as Resend)
    const standard = await prisma.notificationTemplate.findUniqueOrThrow({ where: { systemKey: 'standard' } })
    const res = await sendTemplateTestAction({ id: standard.id })
    expect(res.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const arg = (send.mock.calls[0] as unknown[])[0] as { to: string | string[]; subject: string; html: string }
    expect([arg.to].flat()).toEqual([`${prefix}-admin-with@example.test`])
    expect(arg.subject).toBe('[Test] Payment confirmed – Crystal Kairos')
    expect(arg.html).toContain('Adaeze Okafor') // sample data, not a real member
  })

  it('account emails use their system template, escape values and redact the set-password link', async () => {
    const send = vi.fn(async () => ({ data: { id: `msg_${prefix}-acct` }, error: null }))
    setResendClient({ emails: { send } } as unknown as Resend)
    const res = await sendAccountEmail({
      key: 'membership-approved',
      to: `${prefix}-member@example.test`,
      recipientId: member,
      type: NotificationEventType.MEMBERSHIP_APPROVED,
      variables: {
        memberName: 'Ada <script>alert(1)</script>',
        email: `${prefix}-member@example.test`,
        membershipNumber: 'CK-1',
        tier: 'MEMBER',
        setPasswordUrl: 'https://app.example.test/set-password?token=secret-token',
      },
    })
    expect(res.success).toBe(true)
    const row = await prisma.notification.findUniqueOrThrow({ where: { id: res.notificationId! } })
    const tpl = await prisma.notificationTemplate.findUniqueOrThrow({ where: { systemKey: 'membership-approved' } })
    expect(row.templateId).toBe(tpl.id)
    expect(row.templateVersionId).not.toBeNull()
    expect(row.subject).toBe('Your Application Has Been Approved – Crystal Kairos')
    expect(row.body).toContain('Welcome to the Cooperative, Ada &lt;script&gt;alert(1)&lt;/script&gt;!')
    expect(row.body).toContain('href="https://app.example.test/set-password?token=secret-token"')
    expect(JSON.stringify(row.variables)).not.toContain('secret-token')
    expect((row.variables as Record<string, string>).setPasswordUrl).toBe('[REDACTED]')
  })
})
