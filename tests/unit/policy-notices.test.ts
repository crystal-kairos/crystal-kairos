/**
 * P4-07 — Pure unit tests for policy-update drafts, copy formatting, HTML escaping,
 * template safety, route permissions, and live-refresh policy.
 */
import { describe, expect, it } from 'vitest'
import { AdminPermission, NotificationEventType, UserRole } from '@/generated/prisma/enums'
import {
  appendChangeToCustomBodyText,
  DEFAULT_POLICY_NOTICE_TITLE,
  escapePolicyHtml,
  EXISTING_AGREEMENTS_NOTICE,
  formatPolicyChangeLine,
  generateDraftBodyText,
  parsePolicyChanges,
  POLICY_NOTICE_LIMITS,
  policyChangeKindLabel,
  renderSafeDraftHtml,
  resolveDraftBodyText,
  validatePolicyDraftInput,
  type PolicyChangeEntry,
} from '@/lib/domain/policy-notice'
import {
  canAccessAdminNavSection,
  resolveRequiredPermissionsForAdminPath,
} from '@/lib/authz/permissions'
import { getRefreshPolicy } from '@/features/realtime/refresh-policy'
import { SYSTEM_TEMPLATES } from '@/features/notification/templates/system/defaults'
import { renderEmailTemplate } from '@/features/notification/templates/renderer'
import { validateTemplateContent } from '@/features/notification/templates/blocks'

const sampleChanges: PolicyChangeEntry[] = [
  {
    kind: 'LOAN_RATE',
    productOrTerm: 'Loan 6 Months',
    oldSummary: '5%/mo, daily penalty 0.5%, cap 10%',
    newSummary: '6%/mo, daily penalty 0.75%, cap 15%',
    effectiveFrom: '2027-01-01',
    recordedAt: '2026-12-07T10:00:00.000Z',
  },
  {
    kind: 'SAVINGS_RATE',
    productOrTerm: 'Target Growth <script>alert(1)</script> (12M)',
    oldSummary: 'Unconfigured',
    newSummary: '18%',
    effectiveFrom: '2027-01-01',
    recordedAt: '2026-12-07T10:05:00.000Z',
  },
]

describe('P4-07 policy-notice domain helpers', () => {
  it('parses canonical and legacy changes arrays safely', () => {
    expect(parsePolicyChanges(null)).toEqual([])
    expect(parsePolicyChanges('not-an-array')).toEqual([])

    const parsed = parsePolicyChanges([
      sampleChanges[0],
      {
        kind: 'SAVINGS_RATE',
        product: 'Legacy Plan (6M)',
        old: '10%',
        new: '12%',
        effectiveFrom: '2027-02-01',
      },
      null,
    ])
    expect(parsed).toHaveLength(2)
    expect(parsed[0].productOrTerm).toBe('Loan 6 Months')
    expect(parsed[1]).toMatchObject({
      kind: 'SAVINGS_RATE',
      productOrTerm: 'Legacy Plan (6M)',
      oldSummary: '10%',
      newSummary: '12%',
      effectiveFrom: '2027-02-01',
    })
  })

  it('generates plain-text announcement stating changes, effective dates, and existing agreements unaffected', () => {
    const body = generateDraftBodyText(sampleChanges)
    expect(body).toContain('Loan 6 Months: revised from 5%/mo')
    expect(body).toContain('effective from 2027-01-01')
    expect(body).toContain('Target Growth <script>alert(1)</script> (12M): set to 18%')
    expect(body).toContain(EXISTING_AGREEMENTS_NOTICE)
    expect(body.length).toBeLessThanOrEqual(POLICY_NOTICE_LIMITS.bodyTextMax)
  })

  it('bounds very large change sets cleanly within bodyTextMax', () => {
    const many: PolicyChangeEntry[] = Array.from({ length: 120 }, (_, i) => ({
      kind: 'SAVINGS_RATE',
      productOrTerm: `Long Savings Plan Name Number ${i + 1} (${(i % 12) + 1}M)`,
      oldSummary: `${i}%`,
      newSummary: `${i + 1}%`,
      effectiveFrom: '2027-03-01',
      recordedAt: '2026-12-07T10:00:00.000Z',
    }))
    const body = generateDraftBodyText(many)
    expect(body.length).toBeLessThanOrEqual(POLICY_NOTICE_LIMITS.bodyTextMax)
    expect(body).toContain('additional rate update')
    expect(body).toContain(EXISTING_AGREEMENTS_NOTICE)
  })

  it('preserves manual edits when appending a new change line', () => {
    const custom = 'Custom cooperative notice from the board.\n\nExisting contracts stay the same.'
    const combined = appendChangeToCustomBodyText(custom, sampleChanges[0])
    expect(combined).toContain('Custom cooperative notice from the board.')
    expect(combined).toContain('Additional update:')
    expect(combined).toContain(formatPolicyChangeLine(sampleChanges[0]))
  })

  it('escapes all HTML/script characters in renderSafeDraftHtml', () => {
    const html = renderSafeDraftHtml(
      'Updated <script>alert("xss")</script> & <img src=x onerror=alert(1)>\nSecond line',
    )
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
    expect(html).toContain('&amp;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('<br/>Second line')
    expect(escapePolicyHtml(`'&"<>`)).toBe('&#39;&amp;&quot;&lt;&gt;')
  })

  it('resolves legacy drafts with empty bodyText from changes JSON', () => {
    const resolved = resolveDraftBodyText({ bodyText: '', changes: sampleChanges })
    expect(resolved).toContain('Loan 6 Months')
    expect(resolved).toContain(EXISTING_AGREEMENTS_NOTICE)

    expect(resolveDraftBodyText({ bodyText: '  Custom text  ', changes: sampleChanges })).toBe(
      'Custom text',
    )
  })

  it('validates title and body length constraints', () => {
    expect(validatePolicyDraftInput({ title: 'Hi', bodyText: 'Valid body text here' })).toEqual({
      ok: false,
      field: 'title',
      error: expect.stringContaining('Title must be'),
    })
    expect(validatePolicyDraftInput({ title: DEFAULT_POLICY_NOTICE_TITLE, bodyText: 'Short' })).toEqual({
      ok: false,
      field: 'bodyText',
      error: expect.stringContaining('Announcement text must be'),
    })
    expect(
      validatePolicyDraftInput({
        title: `  ${DEFAULT_POLICY_NOTICE_TITLE}  `,
        bodyText: '  Valid announcement copy for all members.  ',
      }),
    ).toEqual({
      ok: true,
      title: DEFAULT_POLICY_NOTICE_TITLE,
      bodyText: 'Valid announcement copy for all members.',
    })
  })

  it('returns readable labels for change kinds', () => {
    expect(policyChangeKindLabel('LOAN_RATE')).toBe('Loan terms')
    expect(policyChangeKindLabel('SAVINGS_RATE')).toBe('Savings rate')
    expect(policyChangeKindLabel('EAJO_RATE')).toBe('E-ajo policy')
    expect(policyChangeKindLabel('PENALTY_POLICY')).toBe('Penalty policy')
  })
})

describe('P4-07 policy-update email template, permissions & refresh policy', () => {
  it('defines a valid policy-update system template that escapes draft text', () => {
    const def = SYSTEM_TEMPLATES['policy-update']
    expect(def).toBeDefined()
    expect(def.eventType).toBe(NotificationEventType.POLICY_UPDATE)

    const validation = validateTemplateContent(def.content, {
      kind: 'event',
      event: NotificationEventType.POLICY_UPDATE,
    })
    expect(validation.ok).toBe(true)
    expect(validation.errors).toEqual([])

    const rendered = renderEmailTemplate(
      def.content,
      {
        recipientName: 'Ada <b>Member</b>',
        title: 'Rate revision <script>bad()</script>',
        message: 'Line 1\n\n<script>alert(1)</script> & existing loans unaffected.',
        actionUrl: 'https://app.example.test/dashboard/m1',
        eventLabel: 'Policy update',
        inAppNotice: 'Also in Notifications.',
        appUrl: 'https://app.example.test',
      },
      { appUrl: 'https://app.example.test' },
    )
    expect(rendered.html).not.toContain('<script>')
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(rendered.html).toContain('Ada &lt;b&gt;Member&lt;/b&gt;')
    expect(rendered.html).toContain('Open in Crystal Kairos')
  })

  it('gates /admin/policy-updates and its nav item behind POLICY_NOTICES_MANAGE', () => {
    expect(resolveRequiredPermissionsForAdminPath('/admin/policy-updates')).toEqual([
      AdminPermission.POLICY_NOTICES_MANAGE,
    ])
    expect(resolveRequiredPermissionsForAdminPath('/admin/policy-updates/123')).toEqual([
      AdminPermission.POLICY_NOTICES_MANAGE,
    ])
    expect(
      canAccessAdminNavSection(
        UserRole.ADMIN,
        [AdminPermission.NOTIFICATIONS_MANAGE],
        'policy-updates',
      ),
    ).toBe(false)
    expect(
      canAccessAdminNavSection(
        UserRole.ADMIN,
        [AdminPermission.POLICY_NOTICES_MANAGE],
        'policy-updates',
      ),
    ).toBe(true)
    expect(canAccessAdminNavSection(UserRole.OWNER, [], 'policy-updates')).toBe(true)
    expect(
      canAccessAdminNavSection(
        UserRole.USER,
        [AdminPermission.POLICY_NOTICES_MANAGE],
        'policy-updates',
      ),
    ).toBe(false)
  })

  it('uses badge-only polling on policy-update editor routes so unsaved edits are never wiped', () => {
    expect(getRefreshPolicy('/admin/policy-updates').mode).toBe('badge-only')
    expect(getRefreshPolicy('/admin/policy-updates/some-draft-id').mode).toBe('badge-only')
  })
})
