import { describe, expect, it } from 'vitest'
import { checkEnvironmentInventory, ENV_INVENTORY } from '@/lib/config/env-inventory'
import { evaluateSystemHealth, HEALTH_THRESHOLDS, type SystemHealthCounts } from '@/lib/domain/system-health'
import { sanitiseOpsDetails } from '@/lib/services/ops-signals.service'
import { securityHeaderRules } from '@/lib/config/security-headers'

const GOOD_ENV = {
  DATABASE_URL: 'postgresql://u:p@db.example:5432/app?sslmode=require',
  AUTH_SECRET: 'a'.repeat(44),
  NEXTAUTH_URL: 'https://app.example.org',
  NEXT_PUBLIC_APP_URL: 'https://app.example.org',
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  CLOUDINARY_CLOUD_NAME: 'cloud',
  CLOUDINARY_API_KEY: 'key',
  CLOUDINARY_API_SECRET: 'secret',
  CLOUDINARY_BASE_FOLDER: 'crystal-kairos',
  RESEND_API_KEY: 're_live',
  EMAIL_FROM_ADDRESS: 'notifications@example.org',
  EMAIL_FROM_NAME: 'Crystal Kairos',
  RESEND_WEBHOOK_SECRET: 'whsec_x',
  PAYSTACK_SECRET_KEY: 'sk_live_x',
  CRON_SECRET: 'c'.repeat(64),
}

const QUIET: SystemHealthCounts = {
  staleAfterHours: 36,
  staleJobs: [],
  failedJobs: [],
  undeliverableEmails: 0,
  delayedEmails: 0,
  rejectedReceipts: 2,
  membersWithRepeatedRejections: 0,
  unbalancedJournalAttempts: 0,
  storageErrors: 0,
  signInFailures: 3,
  maxFailuresFromOneSource: 2,
  lockouts: 0,
  mfaChallengeFailures: 1,
  stepUpFailures: 0,
  environment: { missing: [], invalid: [], forbidden: [] },
}

describe('environment inventory (P5-05)', () => {
  it('accepts a complete production environment', () => {
    const r = checkEnvironmentInventory(GOOD_ENV)
    expect(r).toEqual({ ok: true, missing: [], missingRecommended: [], invalid: [], forbidden: [] })
  })

  it('reports missing, invalid and forbidden variables by name only, never by value', () => {
    const env = {
      ...GOOD_ENV,
      PAYSTACK_SECRET_KEY: '',
      CRON_SECRET: 'short-secret-value',
      NEXT_PUBLIC_APP_URL: 'http://app.example.org',
      RESEND_WEBHOOK_SECRET: undefined,
      NEXT_PUBLIC_CLOUDINARY_API_SECRET: 'leaked-value',
      MOCK_SESSION_USER: 'someone',
    }
    const r = checkEnvironmentInventory(env)
    expect(r.ok).toBe(false)
    expect(r.missing).toEqual(['PAYSTACK_SECRET_KEY'])
    expect(r.missingRecommended).toEqual(['RESEND_WEBHOOK_SECRET'])
    expect(r.invalid).toEqual([
      'NEXT_PUBLIC_APP_URL must be an https:// address',
      'CRON_SECRET is shorter than 32 characters (the endpoint refuses every call)',
    ])
    expect(r.forbidden).toEqual([
      'NEXT_PUBLIC_CLOUDINARY_API_SECRET exposes a server secret to the browser',
      'MOCK_SESSION_USER is a test-only switch',
    ])
    const text = JSON.stringify(r)
    expect(text).not.toContain('short-secret-value')
    expect(text).not.toContain('leaked-value')
  })

  it('accepts NEXTAUTH_SECRET for AUTH_SECRET and checks the MFA key length', () => {
    const { AUTH_SECRET: _omit, ...rest } = GOOD_ENV
    void _omit
    const r = checkEnvironmentInventory({ ...rest, NEXTAUTH_SECRET: 'b'.repeat(40), MFA_ENCRYPTION_KEY: 'dG9vLXNob3J0' })
    expect(r.missing).toEqual([])
    expect(r.invalid).toEqual(['MFA_ENCRYPTION_KEY is not a base64-encoded 32-byte key'])
  })

  it('lists every variable the app reads in production once', () => {
    const names = ENV_INVENTORY.map((v) => v.name)
    expect(new Set(names).size).toBe(names.length)
    for (const name of ['DATABASE_URL', 'CRON_SECRET', 'PAYSTACK_SECRET_KEY', 'RESEND_API_KEY', 'MFA_ENCRYPTION_KEY']) {
      expect(names).toContain(name)
    }
  })
})

describe('system health rules (P5-05)', () => {
  it('reports nothing when every count is below its threshold', () => {
    expect(evaluateSystemHealth(QUIET)).toEqual([])
  })

  it('flags each monitored area, critical issues first', () => {
    const issues = evaluateSystemHealth({
      ...QUIET,
      failedJobs: ['penalties'],
      undeliverableEmails: 2,
      membersWithRepeatedRejections: 1,
      unbalancedJournalAttempts: 1,
      storageErrors: 4,
      lockouts: HEALTH_THRESHOLDS.lockouts,
      environment: { missing: ['PAYSTACK_SECRET_KEY'], invalid: [], forbidden: [] },
    })
    expect(issues.map((i) => i.area).sort()).toEqual(['auth', 'config', 'email', 'jobs', 'ledger', 'payments', 'storage'])
    const firstWarning = issues.findIndex((i) => i.severity === 'warning')
    expect(issues.slice(0, firstWarning).every((i) => i.severity === 'critical')).toBe(true)
    expect(issues.slice(firstWarning).every((i) => i.severity === 'warning')).toBe(true)
    expect(issues.find((i) => i.area === 'config')?.message).toContain('PAYSTACK_SECRET_KEY')
  })

  it('treats many failures from one address as critical and plain failed sign-ins as a warning', () => {
    const many = evaluateSystemHealth({ ...QUIET, signInFailures: HEALTH_THRESHOLDS.signInFailures })
    expect(many).toHaveLength(1)
    expect(many[0]).toMatchObject({ area: 'auth', severity: 'warning' })
    const oneSource = evaluateSystemHealth({ ...QUIET, maxFailuresFromOneSource: HEALTH_THRESHOLDS.failuresFromOneSource })
    expect(oneSource[0]).toMatchObject({ area: 'auth', severity: 'critical' })
  })

  it('skips the configuration check when it was not run (outside production)', () => {
    expect(evaluateSystemHealth({ ...QUIET, environment: null })).toEqual([])
  })
})

describe('operations signal details (P5-05)', () => {
  it('keeps only allow-listed keys and strips anything that could carry personal data', () => {
    expect(
      sanitiseOpsDetails({
        code: 'UNBALANCED_JOURNAL',
        sourceType: 'PAYMENT',
        lineCount: 3,
        email: 'member@example.org',
        accountNumber: '0123456789',
        purpose: 'receipts <script>',
      }),
    ).toEqual({ code: 'UNBALANCED_JOURNAL', sourceType: 'PAYMENT', lineCount: 3, purpose: 'receiptsscript' })
  })
})

describe('security headers (P5-05)', () => {
  it('sends the baseline headers on every route', () => {
    const rules = securityHeaderRules()
    expect(rules).toHaveLength(1)
    expect(rules[0].source).toBe('/(.*)')
    const byKey = Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]))
    expect(byKey['X-Frame-Options']).toBe('DENY')
    expect(byKey['X-Content-Type-Options']).toBe('nosniff')
    expect(byKey['Strict-Transport-Security']).toMatch(/^max-age=\d+/)
    expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
  })
})
