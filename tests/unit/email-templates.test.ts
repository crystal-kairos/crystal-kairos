/**
 * P4-03 — email-template validation and rendering (pure; no database).
 * Guide "How to test": templates validate required variables and reject unknown variables;
 * values containing HTML/script markup are escaped, not executable.
 */
import { describe, expect, it } from 'vitest'
import { NotificationEventType } from '@/generated/prisma/enums'
import { validateTemplateContent, type TemplateContent } from '@/features/notification/templates/blocks'
import { renderEmailTemplate } from '@/features/notification/templates/renderer'
import {
  ACCOUNT_EMAIL_KEYS,
  TemplateVariableError,
  assertAllowedVariables,
  eventDisplayName,
  getSampleVariables,
  isAssignableEvent,
  listAssignableEvents,
  redactSensitiveVariables,
  scopeOf,
} from '@/features/notification/templates/variables'
import { SYSTEM_TEMPLATES, SYSTEM_TEMPLATE_KEYS } from '@/features/notification/templates/system/defaults'

const EVENT = { kind: 'event', event: NotificationEventType.PAYMENT_CONFIRMED } as const
const APP = { appUrl: 'https://app.example.test' }

function tpl(blocks: TemplateContent['blocks'], subject = '{{title}}'): TemplateContent {
  return { subject, previewText: null, blocks }
}

describe('P4-03 template validation', () => {
  it('accepts every system default in its own scope', () => {
    for (const key of SYSTEM_TEMPLATE_KEYS) {
      const def = SYSTEM_TEMPLATES[key]
      const res = validateTemplateContent(def.content, scopeOf({ systemKey: def.key, eventType: def.eventType }))
      expect(res.errors, key).toEqual([])
    }
  })

  it('rejects unknown and malformed variables', () => {
    const res = validateTemplateContent(
      tpl([{ type: 'paragraph', text: '{{message}} {{passwordHash}} {{ bad-name }} {{open' }]),
      EVENT,
    )
    expect(res.ok).toBe(false)
    expect(res.errors.join('\n')).toContain('unsupported variable {{passwordHash}}')
    expect(res.errors.join('\n')).toContain('"{{bad-name}}" is not a valid variable name')
    expect(res.errors.join('\n')).toContain('not closed')
  })

  it('requires the required variables (message for events, the set-password link for approvals)', () => {
    expect(validateTemplateContent(tpl([{ type: 'paragraph', text: 'Hello {{recipientName}}' }]), EVENT).errors).toContain(
      'The template must use {{message}} (Message (the facts of the event)).',
    )
    const approved = { kind: 'account', key: 'membership-approved' } as const
    const res = validateTemplateContent(
      tpl([{ type: 'paragraph', text: 'Welcome {{memberName}}, number {{membershipNumber}}' }], 'Hi'),
      approved,
    )
    expect(res.errors.some((e) => e.includes('{{setPasswordUrl}}'))).toBe(true)
  })

  it('only allows safe link addresses and link variables in link slots', () => {
    const bad = validateTemplateContent(
      tpl([
        { type: 'paragraph', text: '{{message}} [click](javascript:alert)' },
        { type: 'button', label: 'Go', url: 'javascript:alert(1)' },
        { type: 'button', label: 'Go', url: '{{recipientName}}' },
        { type: 'button', label: 'Go', url: 'https://x.test/{{title}}' },
      ]),
      EVENT,
    )
    expect(bad.ok).toBe(false)
    expect(bad.errors).toHaveLength(4)
    const good = validateTemplateContent(
      tpl([
        { type: 'paragraph', text: '{{message}} [help](https://help.example.test) or [mail](mailto:a@b.test)' },
        { type: 'button', label: 'Open', url: '{{actionUrl}}' },
        { type: 'button', label: 'Loans', url: '/dashboard' },
      ]),
      EVENT,
    )
    expect(good.errors).toEqual([])
    expect(good.variables).toEqual(['title', 'message', 'actionUrl'])
  })

  it('rejects raw-HTML-shaped input that is not a known block', () => {
    const res = validateTemplateContent({ subject: 'x', blocks: [{ type: 'html', html: '<script>x</script>' }] }, EVENT)
    expect(res.ok).toBe(false)
  })
})

describe('P4-03 variable allowlist', () => {
  it('throws INVALID_TEMPLATE_VARIABLE for keys outside the event allowlist or non-string values', () => {
    expect(() => assertAllowedVariables(EVENT, { message: 'x', user: 'x' })).toThrow(TemplateVariableError)
    expect(() => assertAllowedVariables(EVENT, { message: { toString: () => 'x' } })).toThrow('Unsupported variable: message')
    try {
      assertAllowedVariables(EVENT, { passwordHash: 'x' })
    } catch (e) {
      expect((e as TemplateVariableError).code).toBe('INVALID_TEMPLATE_VARIABLE')
    }
    expect(assertAllowedVariables(EVENT, { message: 'ok', actionUrl: undefined })).toEqual({ message: 'ok' })
  })

  it('redacts sensitive values in the stored snapshot', () => {
    const scope = { kind: 'account', key: 'membership-approved' } as const
    expect(redactSensitiveVariables(scope, { setPasswordUrl: 'https://x/set?token=abc', memberName: 'A' })).toEqual({
      setPasswordUrl: '[REDACTED]',
      memberName: 'A',
    })
  })

  it('lists assignable events (email events sent through the outbox only)', () => {
    expect(isAssignableEvent(NotificationEventType.PAYMENT_CONFIRMED)).toBe(true)
    expect(isAssignableEvent(NotificationEventType.RECEIPT_SUBMITTED)).toBe(false) // in-app only
    expect(isAssignableEvent(NotificationEventType.MEMBERSHIP_APPROVED)).toBe(false) // account email
    expect(listAssignableEvents()).not.toContain(NotificationEventType.CUSTOM)
    expect(eventDisplayName(NotificationEventType.EAJO_PAYOUT_PAID)).toBe('E-ajo payout paid')
    expect(ACCOUNT_EMAIL_KEYS).toContain('staff-account-created')
  })
})

describe('P4-03 rendering', () => {
  it('escapes variable values: markup and script are inert text', () => {
    const html = renderEmailTemplate(
      tpl([
        { type: 'heading', text: '{{title}}' },
        { type: 'paragraph', text: 'Dear **{{recipientName}}**,\n\n{{message}}' },
      ]),
      {
        title: '<img src=x onerror=alert(1)>',
        recipientName: '</strong><script>alert(1)</script>',
        message: '**not bold** [x](https://evil.test)\n\nSecond "para"',
      },
      APP,
    ).html
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('<strong>&lt;/strong&gt;&lt;script&gt;alert(1)&lt;/script&gt;</strong>')
    expect(html).toContain('**not bold** [x](https://evil.test)') // markup in values is not interpreted
    expect(html).not.toContain('href="https://evil.test"')
    expect(html).toContain('<p style="margin:0 0 14px;line-height:1.5">Second &quot;para&quot;</p>')
  })

  it('escapes template text, renders bold/links and resolves app paths', () => {
    const { html } = renderEmailTemplate(
      tpl([{ type: 'paragraph', text: 'a <b> & **bold** [help](/help?a=1&b=2) [m](mailto:x@y.test)' }]),
      {},
      APP,
    )
    expect(html).toContain('a &lt;b&gt; &amp; <strong>bold</strong>')
    expect(html).toContain('<a href="https://app.example.test/help?a=1&amp;b=2"')
    expect(html).toContain('<a href="mailto:x@y.test"')
  })

  it('omits a button whose link variable is empty or unsafe, and blocks that end up empty', () => {
    const content = tpl([
      { type: 'paragraph', text: '{{message}}' },
      { type: 'note', text: '{{inAppNotice}}' },
      { type: 'button', label: 'Open', url: '{{actionUrl}}' },
    ])
    const empty = renderEmailTemplate(content, { message: 'Hi', actionUrl: '', inAppNotice: '' }, APP).html
    expect(empty).not.toContain('<a ')
    expect(empty).not.toContain('font-size:12px')
    const unsafe = renderEmailTemplate(content, { message: 'Hi', actionUrl: 'javascript:alert(1)' }, APP).html
    expect(unsafe).not.toContain('javascript:')
    const ok = renderEmailTemplate(content, { message: 'Hi', actionUrl: 'https://app.example.test/dashboard/x' }, APP).html
    expect(ok).toContain('href="https://app.example.test/dashboard/x"')
  })

  it('renders subject and preview text as plain text (no header injection)', () => {
    const res = renderEmailTemplate(
      { subject: '{{title}} – CK', previewText: '<b>{{title}}</b>', blocks: [{ type: 'divider' }] },
      { title: 'Paid\r\nBcc: x@y.test' },
      APP,
    )
    expect(res.subject).toBe('Paid Bcc: x@y.test – CK')
    expect(res.html).toContain('&lt;b&gt;Paid Bcc: x@y.test&lt;/b&gt;')
  })

  it('renders the standard system template with sample data', () => {
    const scope = { kind: 'general' } as const
    const res = renderEmailTemplate(SYSTEM_TEMPLATES.standard.content, getSampleVariables(scope), APP)
    expect(res.subject).toBe('Payment confirmed – Crystal Kairos')
    expect(res.html).toContain('Dear Adaeze Okafor,')
    expect(res.html).toContain('Open in Crystal Kairos')
  })
})
