import { describe, expect, it } from 'vitest'
import { NotificationChannel, NotificationEventType, UserRole } from '@/generated/prisma/enums'
import {
  isEmailRetryDue,
  isSafeInternalPath,
  MAX_EMAIL_ATTEMPTS,
  recipientMatchesAudience,
  resolveRecipientLink,
} from '@/features/notification/rules'
import { NOTIFICATION_CATALOGUE } from '@/features/notification/catalogue'
import { renderNotificationEmail } from '@/features/notification/templates/notification-email'

describe('P4-02 notification rules', () => {
  it('every event type has a catalogue entry with at least one deliverable channel', () => {
    for (const event of Object.values(NotificationEventType)) {
      const entry = NOTIFICATION_CATALOGUE[event]
      expect(entry, event).toBeDefined()
      expect(entry.channels.length).toBeGreaterThan(0)
      for (const c of entry.channels) expect([NotificationChannel.IN_APP, NotificationChannel.EMAIL]).toContain(c)
    }
  })

  it('keeps staff and member audiences apart (D-15)', () => {
    expect(recipientMatchesAudience(UserRole.USER, 'MEMBER')).toBe(true)
    expect(recipientMatchesAudience(UserRole.ADMIN, 'MEMBER')).toBe(false)
    expect(recipientMatchesAudience(UserRole.OWNER, 'MEMBER')).toBe(false)
    expect(recipientMatchesAudience(UserRole.USER, 'STAFF')).toBe(false)
    expect(recipientMatchesAudience(UserRole.ADMIN, 'STAFF')).toBe(true)
    expect(recipientMatchesAudience(UserRole.OWNER, 'STAFF')).toBe(true)
    expect(recipientMatchesAudience(UserRole.USER, 'ANY')).toBe(true)
  })

  it('builds each recipient’s own authenticated link', () => {
    const link = { member: 'loans/abc', staff: '/admin/loans/abc', account: '/security' }
    expect(resolveRecipientLink(link, { id: 'm1', role: UserRole.USER })).toBe('/dashboard/m1/loans/abc')
    expect(resolveRecipientLink(link, { id: 's1', role: UserRole.ADMIN })).toBe('/admin/loans/abc')
    expect(resolveRecipientLink({ member: '' }, { id: 'm1', role: UserRole.USER })).toBe('/dashboard/m1')
    expect(resolveRecipientLink({ member: 'wallet' }, { id: 's1', role: UserRole.OWNER })).toBeNull()
    expect(resolveRecipientLink({ account: '/security' }, { id: 's1', role: UserRole.OWNER })).toBe('/security')
    expect(resolveRecipientLink(undefined, { id: 'm1', role: UserRole.USER })).toBeNull()
  })

  it('accepts only same-origin paths', () => {
    expect(isSafeInternalPath('/admin/recovery')).toBe(true)
    expect(isSafeInternalPath('//evil.example')).toBe(false)
    expect(isSafeInternalPath('https://evil.example')).toBe(false)
    expect(isSafeInternalPath('/\\evil.example')).toBe(false)
    expect(isSafeInternalPath('/javascript:alert(1)')).toBe(false)
    expect(isSafeInternalPath('admin')).toBe(false)
    expect(isSafeInternalPath(null)).toBe(false)
    expect(resolveRecipientLink({ staff: 'https://evil.example' }, { id: 's', role: UserRole.ADMIN })).toBeNull()
  })

  it('backs off email retries (5, 10, 20, 40 minutes) and stops after the maximum', () => {
    const t0 = new Date('2026-12-02T10:00:00Z')
    const at = (min: number) => new Date(t0.getTime() + min * 60_000)
    expect(isEmailRetryDue({ attemptCount: 0, lastAttemptAt: null, retryable: true }, t0)).toBe(true)
    expect(isEmailRetryDue({ attemptCount: 1, lastAttemptAt: t0, retryable: true }, at(4))).toBe(false)
    expect(isEmailRetryDue({ attemptCount: 1, lastAttemptAt: t0, retryable: true }, at(5))).toBe(true)
    expect(isEmailRetryDue({ attemptCount: 2, lastAttemptAt: t0, retryable: true }, at(9))).toBe(false)
    expect(isEmailRetryDue({ attemptCount: 2, lastAttemptAt: t0, retryable: true }, at(10))).toBe(true)
    expect(isEmailRetryDue({ attemptCount: 4, lastAttemptAt: t0, retryable: true }, at(40))).toBe(true)
    expect(isEmailRetryDue({ attemptCount: MAX_EMAIL_ATTEMPTS, lastAttemptAt: t0, retryable: true }, at(999))).toBe(false)
    expect(isEmailRetryDue({ attemptCount: 1, lastAttemptAt: t0, retryable: false }, at(999))).toBe(false)
  })

  it('escapes every value in the email body and links to the app', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test/'
    const html = renderNotificationEmail({
      recipientName: '<script>x</script>',
      title: 'A & B',
      message: 'Line "one"\n\nLine <two>',
      actionPath: '/dashboard/m1/wallet',
      label: 'Wallet',
      alsoInApp: true,
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('A &amp; B')
    expect(html).toContain('Line &lt;two&gt;')
    expect(html).toContain('href="https://app.example.test/dashboard/m1/wallet"')
    expect(html).toContain('under Notifications')
    expect(renderNotificationEmail({ recipientName: 'X', title: 'T', message: 'M', label: 'L' })).not.toContain('href=')
  })
})
