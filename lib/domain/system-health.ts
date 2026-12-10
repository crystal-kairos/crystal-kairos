/**
 * System health rules (P5-05). Pure and client-safe: turns the counts gathered by
 * `lib/services/system-health.service.ts` into owner-facing issues. Messages contain counts and job
 * names only — never member names, emails, amounts, IP hashes or provider error text.
 */

export const HEALTH_WINDOW_DAYS = 7
export const AUTH_WINDOW_HOURS = 24

export const HEALTH_THRESHOLDS = {
  /** A member whose receipts were rejected this many times in the window is flagged. */
  rejectionsPerMember: 3,
  /** Sign-in failures across all accounts in the auth window. */
  signInFailures: 20,
  /** Sign-in failures from a single (hashed) source address in the auth window. */
  failuresFromOneSource: 10,
  /** Account lockouts in the auth window. */
  lockouts: 3,
  /** Failed MFA challenges in the auth window. */
  mfaChallengeFailures: 10,
  /** Failed step-up confirmations in the auth window. */
  stepUpFailures: 5,
} as const

export type HealthArea = 'jobs' | 'email' | 'payments' | 'ledger' | 'storage' | 'auth' | 'config'
export type HealthSeverity = 'critical' | 'warning'

export interface HealthIssue {
  area: HealthArea
  severity: HealthSeverity
  message: string
  href: string
}

export interface SystemHealthCounts {
  staleAfterHours: number
  staleJobs: string[]
  failedJobs: string[]
  undeliverableEmails: number
  delayedEmails: number
  rejectedReceipts: number
  membersWithRepeatedRejections: number
  unbalancedJournalAttempts: number
  storageErrors: number
  signInFailures: number
  maxFailuresFromOneSource: number
  lockouts: number
  mfaChallengeFailures: number
  stepUpFailures: number
  /** Configuration problems (names only); `null` when not checked (outside production). */
  environment: { missing: string[]; invalid: string[]; forbidden: string[] } | null
}

export const HEALTH_AREA_LABEL: Record<HealthArea, string> = {
  jobs: 'Scheduled jobs',
  email: 'Email delivery',
  payments: 'Payment receipts',
  ledger: 'Ledger',
  storage: 'File storage (Cloudinary)',
  auth: 'Sign-in activity',
  config: 'Configuration',
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const ACTIVITY_LOG = '/admin/activity'

export function evaluateSystemHealth(c: SystemHealthCounts): HealthIssue[] {
  const issues: HealthIssue[] = []
  const t = HEALTH_THRESHOLDS

  if (c.environment) {
    const { missing, invalid, forbidden } = c.environment
    if (missing.length + invalid.length + forbidden.length > 0) {
      const names = [...missing, ...invalid.map((l) => l.split(' ')[0]), ...forbidden.map((l) => l.split(' ')[0])]
      issues.push({
        area: 'config',
        severity: 'critical',
        message: `Production settings need attention: ${names.join(', ')}. Run \`pnpm env:check\` (docs/operations/environment.md).`,
        href: '/admin/settings/health',
      })
    }
  }

  if (c.unbalancedJournalAttempts > 0) {
    issues.push({
      area: 'ledger',
      severity: 'critical',
      message: `${plural(c.unbalancedJournalAttempts, 'unbalanced ledger posting was', 'unbalanced ledger postings were')} refused in the last ${HEALTH_WINDOW_DAYS} days. Nothing was posted, but it points to a bug: report it to the developer.`,
      href: `${ACTIVITY_LOG}?q=OPS.UNBALANCED_JOURNAL_BLOCKED`,
    })
  }

  if (c.failedJobs.length > 0) {
    issues.push({
      area: 'jobs',
      severity: 'critical',
      message: `${plural(c.failedJobs.length, 'scheduled job')} failed on the last run: ${c.failedJobs.join(', ')}.`,
      href: '/admin/settings/jobs?status=attention',
    })
  }
  if (c.staleJobs.length > 0) {
    issues.push({
      area: 'jobs',
      severity: 'critical',
      message: `${plural(c.staleJobs.length, 'scheduled job has', 'scheduled jobs have')} not completed in the last ${c.staleAfterHours} hours: ${c.staleJobs.join(', ')}.`,
      href: '/admin/settings/jobs?status=attention',
    })
  }

  if (c.undeliverableEmails > 0) {
    issues.push({
      area: 'email',
      severity: 'warning',
      message: `${plural(c.undeliverableEmails, 'email')} could not be delivered in the last ${HEALTH_WINDOW_DAYS} days (bounced or out of retries).`,
      href: '/admin/settings/jobs',
    })
  }
  if (c.delayedEmails > 0) {
    issues.push({
      area: 'email',
      severity: 'warning',
      message: `${plural(c.delayedEmails, 'email has', 'emails have')} been waiting more than an hour to be sent.`,
      href: '/admin/settings/jobs',
    })
  }

  if (c.storageErrors > 0) {
    issues.push({
      area: 'storage',
      severity: 'warning',
      message: `${plural(c.storageErrors, 'file upload or download')} failed at Cloudinary in the last ${HEALTH_WINDOW_DAYS} days.`,
      href: `${ACTIVITY_LOG}?q=OPS.STORAGE_ERROR`,
    })
  }

  if (c.membersWithRepeatedRejections > 0) {
    issues.push({
      area: 'payments',
      severity: 'warning',
      message: `${plural(c.membersWithRepeatedRejections, 'member has', 'members have')} had ${t.rejectionsPerMember} or more receipts rejected in the last ${HEALTH_WINDOW_DAYS} days. Check whether they need help, or whether the receipts are suspicious.`,
      href: '/admin/verification',
    })
  }

  const authReasons: string[] = []
  let authCritical = false
  if (c.signInFailures >= t.signInFailures) authReasons.push(plural(c.signInFailures, 'failed sign-in'))
  if (c.maxFailuresFromOneSource >= t.failuresFromOneSource) {
    authReasons.push(`${c.maxFailuresFromOneSource} failed sign-ins from one address`)
    authCritical = true
  }
  if (c.lockouts >= t.lockouts) {
    authReasons.push(plural(c.lockouts, 'account lockout'))
    authCritical = true
  }
  if (c.mfaChallengeFailures >= t.mfaChallengeFailures) authReasons.push(plural(c.mfaChallengeFailures, 'failed MFA code'))
  if (c.stepUpFailures >= t.stepUpFailures) {
    authReasons.push(plural(c.stepUpFailures, 'failed step-up confirmation'))
    authCritical = true
  }
  if (authReasons.length > 0) {
    issues.push({
      area: 'auth',
      severity: authCritical ? 'critical' : 'warning',
      message: `Unusual sign-in activity in the last ${AUTH_WINDOW_HOURS} hours: ${authReasons.join(', ')}. See docs/operations/incident-response.md.`,
      href: `${ACTIVITY_LOG}?type=AUTH`,
    })
  }

  const order: Record<HealthSeverity, number> = { critical: 0, warning: 1 }
  return issues.sort((a, b) => order[a.severity] - order[b.severity])
}

/** Areas the P4-04 scheduler alert already shows on the dashboard. */
export const SCHEDULER_ALERT_AREAS: ReadonlySet<HealthArea> = new Set(['jobs', 'email'])
