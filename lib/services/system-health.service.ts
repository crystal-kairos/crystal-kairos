import { prisma } from '@/lib/prisma'
import { PaymentSubmissionStatus } from '@/generated/prisma/enums'
import { getSchedulerHealth } from '@/lib/jobs/registry'
import { AuditAction } from '@/lib/services/audit.service'
import { checkEnvironmentInventory } from '@/lib/config/env-inventory'
import {
  AUTH_WINDOW_HOURS,
  HEALTH_THRESHOLDS,
  HEALTH_WINDOW_DAYS,
  evaluateSystemHealth,
  type HealthIssue,
  type SystemHealthCounts,
} from '@/lib/domain/system-health'

export interface SystemHealth {
  checkedAt: string
  counts: SystemHealthCounts
  issues: HealthIssue[]
}

const HOUR = 60 * 60 * 1000

/**
 * Gathers the owner's operations-health counts (P5-05): scheduler and email (P4-04), repeated receipt
 * rejections, refused unbalanced postings and Cloudinary failures (`OPS.*` signals), sign-in
 * anomalies (auth audit events) and — in production only — the environment inventory. Read-only.
 */
export async function getSystemHealth(
  now: Date = new Date(),
  opts: {
    staleAfterHours?: number
    checkEnvironment?: boolean
    env?: Record<string, string | undefined>
    /** False skips the per-job scheduler queries (the dashboard's P4-04 alert already runs them). */
    includeScheduler?: boolean
  } = {},
): Promise<SystemHealth> {
  const staleAfterHours = opts.staleAfterHours ?? 36
  const since = new Date(now.getTime() - HEALTH_WINDOW_DAYS * 24 * HOUR)
  const authSince = new Date(now.getTime() - AUTH_WINDOW_HOURS * HOUR)
  const checkEnvironment = opts.checkEnvironment ?? process.env.NODE_ENV === 'production'

  const [scheduler, rejectedReceipts, rejectionsByMember, opsCounts, authCounts, busiestSource] = await Promise.all([
    opts.includeScheduler === false
      ? Promise.resolve({ staleJobs: [], failedJobs: [], undeliverableEmails: 0, delayedEmails: 0 })
      : getSchedulerHealth(now, staleAfterHours),
    // Rejection sets `confirmedAt` (the decision time; P5-03 index).
    prisma.paymentSubmission.count({
      where: { status: PaymentSubmissionStatus.REJECTED, confirmedAt: { gte: since, lte: now } },
    }),
    prisma.paymentSubmission.groupBy({
      by: ['memberId'],
      where: { status: PaymentSubmissionStatus.REJECTED, confirmedAt: { gte: since, lte: now } },
      _count: { _all: true },
      having: { memberId: { _count: { gte: HEALTH_THRESHOLDS.rejectionsPerMember } } },
    }),
    prisma.auditEvent.groupBy({
      by: ['action'],
      where: {
        action: { in: [AuditAction.OPS_UNBALANCED_JOURNAL_BLOCKED, AuditAction.OPS_STORAGE_ERROR] },
        createdAt: { gte: since, lte: now },
      },
      _count: { _all: true },
    }),
    prisma.auditEvent.groupBy({
      by: ['action'],
      where: {
        action: {
          in: [
            AuditAction.AUTH_SIGN_IN_FAILURE,
            AuditAction.AUTH_LOCKOUT,
            AuditAction.AUTH_MFA_CHALLENGE_FAILED,
            AuditAction.AUTH_STEP_UP_FAILED,
          ],
        },
        createdAt: { gte: authSince, lte: now },
      },
      _count: { _all: true },
    }),
    prisma.auditEvent.groupBy({
      by: ['ipHash'],
      where: {
        action: AuditAction.AUTH_SIGN_IN_FAILURE,
        ipHash: { not: null },
        createdAt: { gte: authSince, lte: now },
      },
      _count: { _all: true },
      orderBy: { _count: { ipHash: 'desc' } },
      take: 1,
    }),
  ])

  const countOf = (rows: Array<{ action: string; _count: { _all: number } }>, action: string) =>
    rows.find((r) => r.action === action)?._count._all ?? 0

  let environment: SystemHealthCounts['environment'] = null
  if (checkEnvironment) {
    const r = checkEnvironmentInventory(opts.env ?? process.env)
    environment = { missing: r.missing, invalid: r.invalid, forbidden: r.forbidden }
  }

  const counts: SystemHealthCounts = {
    staleAfterHours,
    staleJobs: scheduler.staleJobs,
    failedJobs: scheduler.failedJobs,
    undeliverableEmails: scheduler.undeliverableEmails,
    delayedEmails: scheduler.delayedEmails,
    rejectedReceipts,
    membersWithRepeatedRejections: rejectionsByMember.length,
    unbalancedJournalAttempts: countOf(opsCounts, AuditAction.OPS_UNBALANCED_JOURNAL_BLOCKED),
    storageErrors: countOf(opsCounts, AuditAction.OPS_STORAGE_ERROR),
    signInFailures: countOf(authCounts, AuditAction.AUTH_SIGN_IN_FAILURE),
    maxFailuresFromOneSource: busiestSource[0]?._count._all ?? 0,
    lockouts: countOf(authCounts, AuditAction.AUTH_LOCKOUT),
    mfaChallengeFailures: countOf(authCounts, AuditAction.AUTH_MFA_CHALLENGE_FAILED),
    stepUpFailures: countOf(authCounts, AuditAction.AUTH_STEP_UP_FAILED),
    environment,
  }

  return { checkedAt: now.toISOString(), counts, issues: evaluateSystemHealth(counts) }
}
