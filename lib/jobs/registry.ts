/**
 * Scheduled-job registry and runner (P4-04).
 *
 * - **What runs:** `JOBS` lists every job in the order of one daily run (guide P4-04, see
 *   `docs/operations/scheduler.md`). The job *functions* live in `lib/jobs/*.job.ts` and are pure,
 *   idempotent and catch-up by date; this file only wraps them.
 * - **Runs and cursors:** each job has one `JobRun` per run key (the Lagos day for daily jobs, the
 *   UTC minute for frequent ones). A call works through bounded batches until its time budget is
 *   spent, stores the cursor, and reports `hasMore`; the next call resumes from the cursor with the
 *   same `asOf`, so a long run never processes an item twice.
 * - **Leases:** a `JobLease` row per job; an overlapping trigger cannot hold it at the same time
 *   and stops (`busy`) instead of processing the same job.
 * - **Failures:** an error is recorded on the run (message only, no personal data) and retried by
 *   the next call, at most `MAX_ATTEMPTS` times; then the run is `FAILED` until the next day (or a
 *   forced re-run). Jobs after a failed one still run: each is independent and idempotent.
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { JobRunStatus } from '@/generated/prisma/enums'
import { Prisma } from '@/generated/prisma/client'
import { toLagosDateString } from '@/lib/domain/dates'
import { runInterestRecognitionJob } from '@/lib/jobs/interest-recognition.job'
import { runWalletAutoApplyJob } from '@/lib/jobs/wallet-auto-apply.job'
import { runPenaltiesJob } from '@/lib/jobs/penalties.job'
import { runSavingsForfeitureJob } from '@/lib/jobs/savings-forfeiture.job'
import { runRecoveryCasesJob } from '@/lib/jobs/recovery-cases.job'
import { runSavingsAccrualJob } from '@/lib/jobs/savings-accrual.job'
import { runSavingsMaturityJob } from '@/lib/jobs/maturity.job'
import { runSavingsExpiryJob } from '@/lib/jobs/savings-expiry.job'
import { runLoanOfferExpiryJob } from '@/lib/jobs/loan-offers.job'
import { runPayoutEligibilityJob } from '@/lib/jobs/payout-eligibility.job'
import { runReviewSlaJob } from '@/lib/jobs/review-sla.job'
import { runUnidentifiedDepositAgeingJob } from '@/lib/jobs/unidentified-deposit-ageing.job'
import { runBankNamePolicyComplianceJob } from '@/lib/jobs/bank-name-policy-compliance.job'
import { runPenaltyNoticesJob } from '@/lib/jobs/penalty-notices.job'
import { runDueRemindersJob } from '@/lib/jobs/due-reminders.job'
import { runNotificationDispatchJob } from '@/lib/jobs/notification-dispatch.job'
import { runScheduledCampaignsJob } from '@/lib/jobs/scheduled-campaigns.job'
import { safeErrorSummary } from '@/lib/jobs/error-summary'
import { classifyJobHealth, isJobOverdue, type JobCategory, type JobHealthState } from '@/lib/domain/job-health'

export { safeErrorSummary }

export type JobCadence = 'daily' | 'frequent'

export interface JobContext {
  /** Lagos day the run works as of (YYYY-MM-DD). Fixed for the whole run, across calls. */
  asOf: string
  /** Wall-clock time of this call. */
  now: Date
  /** Resume point; null on the first call of a run. */
  cursor: string | null
  /** Items to handle in this step. */
  limit: number
  /** Values fixed when the run was created (`prepare`). */
  params: Record<string, string | null>
  /** Restrict to these members (tests only; never from the HTTP endpoint). */
  memberIds?: string[]
}

export interface JobStepResult {
  processed: number
  failed?: number
  nextCursor: string | null
  /** Counts for the run record (numbers only; no names, emails or account numbers). */
  counts?: Record<string, number>
}

export interface JobDefinition {
  name: string
  /** Area shown as a filter on the owner's jobs page. */
  category: JobCategory
  cadence: JobCadence
  description: string
  /** Moves money between a member's accounts (only wallet auto-apply, wallet → obligation). */
  movesMoney: boolean
  /** Computes per-run values once, when the run starts (e.g. the catch-up window). */
  prepare?: (ctx: { asOf: string; now: Date }) => Promise<Record<string, string | null>>
  step: (ctx: JobContext) => Promise<JobStepResult>
}

/** Last day a job finished successfully (run key of its latest SUCCEEDED daily run). */
async function lastSucceededDay(jobName: string, before: string): Promise<string | null> {
  const run = await prisma.jobRun.findFirst({
    where: { jobName, status: JobRunStatus.SUCCEEDED, runKey: { lt: before } },
    orderBy: { runKey: 'desc' },
    select: { runKey: true },
  })
  return run?.runKey ?? null
}

/** Every job, in the order of one daily run. */
export const JOBS: readonly JobDefinition[] = [
  {
    name: 'interest-recognition',
    category: 'LOANS',
    cadence: 'daily',
    description: 'Posts loan interest income on each instalment due date (ledger only).',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runInterestRecognitionJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.instalmentsRecognised, nextCursor: r.nextCursor, counts: { instalmentsRecognised: r.instalmentsRecognised } }
    },
  },
  {
    // P3-06 hand-over: wallet auto-apply runs before the penalty evaluation so money already in
    // the wallet settles due amounts before a penalty is accrued (the value-date engine would
    // reverse such a penalty anyway; this order avoids the accrue-then-reverse noise).
    name: 'wallet-auto-apply',
    category: 'WALLET',
    cadence: 'daily',
    description: 'Applies wallet money to due loans, then due e-ajo contributions (never savings, never recovery).',
    movesMoney: true,
    step: async (ctx) => {
      const r = await runWalletAutoApplyJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return {
        processed: r.membersChecked,
        nextCursor: r.nextCursor,
        counts: { membersApplied: r.membersApplied, paymentsCreated: r.paymentsCreated },
      }
    },
  },
  {
    name: 'penalties',
    category: 'LATENESS',
    cadence: 'daily',
    description: 'Accrues loan and e-ajo late penalties (cap, review shield, value dates) and savings forfeiture.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runPenaltiesJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return {
        processed: r.loansProcessed + r.eajoMembersProcessed + r.savingsPlansProcessed,
        nextCursor: r.nextCursor,
        counts: {
          accrualsCreated: r.accrualsCreated,
          accrualsReversed: r.accrualsReversed,
          forfeitedPeriods: r.forfeitedPeriodsCount,
        },
      }
    },
  },
  {
    name: 'savings-forfeiture',
    category: 'SAVINGS',
    cadence: 'daily',
    description: 'Marks unpaid regular-savings periods overdue and forfeits their interest after day +7 (incl. matured plans).',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runSavingsForfeitureJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.examined, nextCursor: r.nextCursor, counts: { forfeited: r.forfeited } }
    },
  },
  {
    name: 'recovery-cases',
    category: 'LATENESS',
    cadence: 'daily',
    description: 'Opens recovery cases on day +15 and advances notices; never executes or moves money.',
    movesMoney: false,
    step: async (ctx) => {
      // One step: bounded by the number of overdue obligations; its staff notice is per run day.
      const r = await runRecoveryCasesJob({ asOf: ctx.asOf })
      const counts = {
        opened: r.opened.length,
        reopened: r.reopened.length,
        closedPaid: r.closedPaid.length,
        readyForExecution: r.readyForExecution.length,
        errors: r.errors.length,
      }
      return {
        processed: counts.opened + counts.reopened + counts.closedPaid + counts.readyForExecution,
        failed: r.errors.length,
        nextCursor: null,
        counts,
      }
    },
  },
  {
    name: 'savings-accrual',
    category: 'SAVINGS',
    cadence: 'daily',
    description: 'Posts month-end and maturity savings interest accruals per lot (ledger only).',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runSavingsAccrualJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.plans, nextCursor: r.nextCursor, counts: { postings: r.postings } }
    },
  },
  {
    name: 'maturity',
    category: 'SAVINGS',
    cadence: 'daily',
    description: 'Marks savings plans MATURED and tells the member.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runSavingsMaturityJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.matured, nextCursor: r.nextCursor, counts: { matured: r.matured } }
    },
  },
  {
    name: 'savings-expiry',
    category: 'SAVINGS',
    cadence: 'daily',
    description: 'Cancels PENDING savings plans without a first deposit after the window.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runSavingsExpiryJob({ asOf: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.examined, nextCursor: r.nextCursor, counts: { cancelled: r.cancelled } }
    },
  },
  {
    name: 'loan-offer-expiry',
    category: 'LOANS',
    cadence: 'daily',
    description: 'Expires loan offers not accepted in time and releases their guarantee reservations.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runLoanOfferExpiryJob({ now: ctx.now, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return { processed: r.expired, nextCursor: r.nextCursor, counts: { expired: r.expired } }
    },
  },
  {
    name: 'payout-eligibility',
    category: 'EAJO',
    cadence: 'daily',
    description: 'Marks e-ajo payouts ELIGIBLE (or no longer eligible) and completes finished participations.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runPayoutEligibilityJob({ today: ctx.asOf, afterId: ctx.cursor, limit: ctx.limit, memberIds: ctx.memberIds })
      return {
        processed: r.checked,
        nextCursor: r.nextCursor,
        counts: { becameEligible: r.becameEligible, becameNotEligible: r.becameNotEligible, completed: r.completed },
      }
    },
  },
  {
    name: 'review-sla',
    category: 'PAYMENTS',
    cadence: 'daily',
    description: 'Flags receipts waiting longer than the review SLA and reminds reviewers.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runReviewSlaJob({ now: ctx.now })
      return { processed: r.newlyFlagged, nextCursor: null, counts: { late: r.late, newlyFlagged: r.newlyFlagged } }
    },
  },
  {
    name: 'unidentified-deposit-ageing',
    category: 'PAYMENTS',
    cadence: 'daily',
    description: 'Flags unidentified deposits unmatched for too long and tells reconciliation staff.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runUnidentifiedDepositAgeingJob({ today: ctx.asOf })
      return { processed: r.newlyFlagged, nextCursor: null, counts: { ageing: r.ageing, newlyFlagged: r.newlyFlagged } }
    },
  },
  {
    // UF-09 review: members blocked by the bank name policy (e.g. accounts accepted before UF-09) are told once.
    name: 'bank-name-policy-compliance',
    category: 'MEMBERS',
    cadence: 'daily',
    description: 'Tells members whose primary bank account fails the bank name policy to update it.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runBankNamePolicyComplianceJob({ memberIds: ctx.memberIds })
      return { processed: r.notified, nextCursor: null, counts: { failing: r.failing, notified: r.notified } }
    },
  },
  {
    // P4-05: runs in the hourly frequent set right before notification-dispatch (and in the daily set).
    name: 'scheduled-campaigns',
    category: 'NOTIFICATIONS',
    cadence: 'frequent',
    description: 'Enqueues per-recipient notifications for scheduled custom/bulk campaigns whose send time has arrived.',
    movesMoney: false,
    step: async (ctx) => {
      const r = await runScheduledCampaignsJob({ now: ctx.now, afterId: ctx.cursor, limit: ctx.limit })
      return {
        processed: r.dispatched,
        failed: r.failed,
        nextCursor: r.nextCursor,
        counts: { dispatched: r.dispatched, notificationsEnqueued: r.notificationsEnqueued },
      }
    },
  },
  {
    name: 'penalty-notices',
    category: 'NOTIFICATIONS',
    cadence: 'daily',
    description: 'Tells each member about penalties charged since the last run (one digest).',
    movesMoney: false,
    prepare: async ({ asOf }) => ({ since: await lastSucceededDay('penalty-notices', asOf) }),
    step: async (ctx) => {
      const r = await runPenaltyNoticesJob({
        today: ctx.asOf,
        since: ctx.params.since,
        afterId: ctx.cursor,
        limit: ctx.limit,
        memberIds: ctx.memberIds,
      })
      return { processed: r.notified, nextCursor: r.nextCursor, counts: { accruals: r.accruals, notified: r.notified } }
    },
  },
  {
    name: 'due-reminders',
    category: 'NOTIFICATIONS',
    cadence: 'daily',
    description: 'Reminders before and on due dates, before savings maturity, and for guarantor requests still waiting.',
    movesMoney: false,
    prepare: async ({ asOf }) => ({ since: await lastSucceededDay('due-reminders', asOf) }),
    step: async (ctx) => {
      const r = await runDueRemindersJob({
        today: ctx.asOf,
        since: ctx.params.since,
        afterId: ctx.cursor,
        limit: ctx.limit,
        memberIds: ctx.memberIds,
      })
      return { processed: r.notified, nextCursor: r.nextCursor, counts: { items: r.items, notified: r.notified } }
    },
  },
  {
    // Last in the daily run (sends the emails the jobs above queued) and on its own every hour.
    name: 'notification-dispatch',
    category: 'NOTIFICATIONS',
    cadence: 'frequent',
    description: 'Sends queued emails and retries failed ones after their back-off.',
    movesMoney: false,
    step: async (ctx) => {
      // 50 emails per step (~15 s at the provider); retry rows still in back-off are skipped, not sent.
      const limit = Math.max(ctx.limit, 50)
      const r = await runNotificationDispatchJob({ now: new Date(), limit })
      // A full batch may mean more are waiting; a short one means done.
      return {
        processed: r.sent,
        failed: r.failed,
        nextCursor: r.attempted >= limit ? 'more' : null,
        counts: { attempted: r.attempted, sent: r.sent, failed: r.failed },
      }
    },
  },
]

export const JOB_NAMES = JOBS.map((j) => j.name)

/** Jobs of a set, in run order. The daily set ends with the email dispatch. */
export function jobsForSet(set: 'daily' | 'frequent'): JobDefinition[] {
  if (set === 'frequent') return JOBS.filter((j) => j.cadence === 'frequent')
  return [...JOBS]
}

export function getJob(name: string): JobDefinition | undefined {
  return JOBS.find((j) => j.name === name)
}

// ─── Runner ──────────────────────────────────────────────────────────────────

export const DEFAULT_BUDGET_MS = 45_000
export const DEFAULT_BATCH_SIZE = 25
export const MAX_ATTEMPTS = 3
const LEASE_MARGIN_MS = 60_000
const FREQUENT_RUN_RETENTION_DAYS = 30

export interface RunJobsOptions {
  /** Default: the daily set. */
  set?: 'daily' | 'frequent'
  /** Run just this job (by name). */
  job?: string
  /** Re-run jobs already finished (SUCCEEDED/FAILED) for this run key. Jobs are idempotent. */
  force?: boolean
  now?: Date
  /** Override the Lagos day (tests). */
  asOf?: string
  budgetMs?: number
  batchSize?: number
  trigger?: 'CRON' | 'MANUAL' | 'TEST'
  /** Tests only. */
  memberIds?: string[]
  /** Tests only: replaces the job list. */
  jobs?: readonly JobDefinition[]
  /** Tests only: monotonic clock in ms (default Date.now). */
  clock?: () => number
  /** Lease holder id (default: random per call). */
  holder?: string
}

export type JobOutcomeStatus = 'SUCCEEDED' | 'IN_PROGRESS' | 'RETRYING' | 'FAILED' | 'ALREADY_DONE' | 'BUSY' | 'NOT_REACHED'

export interface JobOutcome {
  job: string
  runKey: string
  status: JobOutcomeStatus
  processed: number
  failed: number
  error?: string
}

export interface RunJobsResult {
  asOf: string
  processed: number
  failed: number
  hasMore: boolean
  busy: string[]
  jobs: JobOutcome[]
}

export class UnknownJobError extends Error {
  code = 'UNKNOWN_JOB'
}

/** Tries to take (or renew) the job's lease. Returns false when another holder has it. */
export async function acquireJobLease(jobName: string, holder: string, now: Date, ttlMs: number): Promise<boolean> {
  const expires = new Date(now.getTime() + ttlMs)
  const rows = await prisma.$queryRaw<{ jobName: string }[]>`
    INSERT INTO "job_leases" ("jobName", "lockedBy", "leaseAcquiredAt", "leaseExpiresAt")
    VALUES (${jobName}, ${holder}, ${now}, ${expires})
    ON CONFLICT ("jobName") DO UPDATE
      SET "lockedBy" = EXCLUDED."lockedBy",
          "leaseAcquiredAt" = CASE WHEN "job_leases"."lockedBy" = EXCLUDED."lockedBy"
                                   THEN "job_leases"."leaseAcquiredAt" ELSE EXCLUDED."leaseAcquiredAt" END,
          "leaseExpiresAt" = EXCLUDED."leaseExpiresAt"
      WHERE "job_leases"."leaseExpiresAt" < ${now} OR "job_leases"."lockedBy" = EXCLUDED."lockedBy"
    RETURNING "jobName"`
  return rows.length === 1
}

export async function releaseJobLease(jobName: string, holder: string): Promise<void> {
  await prisma.jobLease.deleteMany({ where: { jobName, lockedBy: holder } })
}

function mergeCounts(prev: unknown, add: Record<string, number> | undefined): Record<string, number> {
  const base: Record<string, number> = {}
  if (prev && typeof prev === 'object') {
    for (const [k, v] of Object.entries(prev as Record<string, unknown>)) if (typeof v === 'number') base[k] = v
  }
  for (const [k, v] of Object.entries(add ?? {})) base[k] = (base[k] ?? 0) + v
  return base
}

interface RunMetadata {
  params?: Record<string, string | null>
  counts?: Record<string, number>
}

/** Finds or starts the run of `def` for `runKey`. Returns null when it is already finished. */
async function openRun(def: JobDefinition, runKey: string, asOf: string, now: Date, options: RunJobsOptions) {
  const existing = await prisma.jobRun.findUnique({ where: { jobName_runKey: { jobName: def.name, runKey } } })
  if (existing && existing.status !== JobRunStatus.RUNNING && !options.force) return null
  if (existing && existing.status === JobRunStatus.RUNNING) return existing

  const params = def.prepare ? await def.prepare({ asOf, now }) : {}
  const metadata = { params, counts: {} } satisfies RunMetadata
  if (existing) {
    // Forced re-run of a finished run: start again from the beginning (jobs are idempotent).
    return prisma.jobRun.update({
      where: { id: existing.id },
      data: {
        status: JobRunStatus.RUNNING,
        cursor: null,
        attempts: 0,
        errorMessage: null,
        finishedAt: null,
        startedAt: now,
        lastProgressAt: now,
        trigger: options.trigger ?? 'CRON',
        metadata,
      },
    })
  }
  // A newer run supersedes unfinished older ones (catch-up jobs redo their work as of the new day).
  await prisma.jobRun.updateMany({
    where: { jobName: def.name, status: JobRunStatus.RUNNING, runKey: { lt: runKey } },
    data: { status: JobRunStatus.FAILED, finishedAt: now, errorMessage: `Superseded by the run for ${runKey}.` },
  })
  try {
    return await prisma.jobRun.create({
      data: { jobName: def.name, runKey, asOf, trigger: options.trigger ?? 'CRON', startedAt: now, lastProgressAt: now, metadata },
    })
  } catch (error) {
    // Another trigger created it a moment ago.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: def.name, runKey } } })
    }
    throw error
  }
}

/**
 * Runs a set of jobs (or one job) within a time budget. Call again while `hasMore` is true.
 */
export async function runScheduledJobs(options: RunJobsOptions = {}): Promise<RunJobsResult> {
  const clock = options.clock ?? (() => Date.now())
  const startedMs = clock()
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS
  const deadline = startedMs + budgetMs
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE)
  const now = options.now ?? new Date()
  const asOf = options.asOf ?? toLagosDateString(now)
  const holder = options.holder ?? randomUUID()

  let defs: JobDefinition[]
  const pool = options.jobs ?? JOBS
  if (options.job) {
    const def = pool.find((j) => j.name === options.job)
    if (!def) throw new UnknownJobError(`Unknown job "${options.job}".`)
    defs = [def]
  } else if (options.jobs) {
    defs = [...options.jobs]
  } else {
    defs = jobsForSet(options.set ?? 'daily')
  }

  const result: RunJobsResult = { asOf, processed: 0, failed: 0, hasMore: false, busy: [], jobs: [] }
  let stop = false

  for (const def of defs) {
    // Frequent runs (hourly email dispatch) get a run per UTC minute; everything else one per Lagos day.
    const frequentCall = options.set === 'frequent' || (options.job === def.name && def.cadence === 'frequent')
    const runKey = frequentCall ? now.toISOString().slice(0, 16) : asOf
    const outcome: JobOutcome = { job: def.name, runKey, status: 'NOT_REACHED', processed: 0, failed: 0 }
    result.jobs.push(outcome)
    if (stop) continue
    if (clock() >= deadline) {
      outcome.status = 'NOT_REACHED'
      result.hasMore = true
      stop = true
      continue
    }

    if (!(await acquireJobLease(def.name, holder, new Date(), budgetMs + LEASE_MARGIN_MS))) {
      // Another trigger is working on this job (and the ones after it): leave them to it.
      outcome.status = 'BUSY'
      result.busy.push(def.name)
      stop = true
      continue
    }

    try {
      const run = await openRun(def, runKey, asOf, now, options)
      if (!run) {
        outcome.status = 'ALREADY_DONE'
        continue
      }
      const meta = (run.metadata ?? {}) as RunMetadata
      let cursor = run.cursor
      let counts = meta.counts ?? {}
      let finished = false
      await prisma.jobRun.update({ where: { id: run.id }, data: { invocations: { increment: 1 } } })

      while (clock() < deadline) {
        let step: JobStepResult
        try {
          step = await def.step({
            asOf: run.asOf,
            now,
            cursor,
            limit: batchSize,
            params: meta.params ?? {},
            memberIds: options.memberIds,
          })
        } catch (error) {
          const message = safeErrorSummary(error)
          const updated = await prisma.jobRun.update({
            where: { id: run.id },
            data: { attempts: { increment: 1 }, errorMessage: message, lastProgressAt: new Date() },
          })
          const gaveUp = updated.attempts >= MAX_ATTEMPTS
          if (gaveUp) {
            await prisma.jobRun.update({ where: { id: run.id }, data: { status: JobRunStatus.FAILED, finishedAt: new Date() } })
          } else {
            result.hasMore = true
          }
          outcome.status = gaveUp ? 'FAILED' : 'RETRYING'
          outcome.error = message
          outcome.failed++
          result.failed++
          console.error('Scheduled job failed', { job: def.name, runKey, attempt: updated.attempts, error: message })
          break
        }

        cursor = step.nextCursor
        counts = mergeCounts(counts, step.counts)
        outcome.processed += step.processed
        outcome.failed += step.failed ?? 0
        result.processed += step.processed
        result.failed += step.failed ?? 0
        finished = step.nextCursor === null
        await prisma.jobRun.update({
          where: { id: run.id },
          data: {
            cursor,
            recordsProcessed: { increment: step.processed },
            recordsFailed: { increment: step.failed ?? 0 },
            lastProgressAt: new Date(),
            metadata: { params: meta.params ?? {}, counts } satisfies RunMetadata,
            ...(finished ? { status: JobRunStatus.SUCCEEDED, finishedAt: new Date(), errorMessage: null } : {}),
          },
        })
        if (finished) break
        if (!(await acquireJobLease(def.name, holder, new Date(), budgetMs + LEASE_MARGIN_MS))) {
          // The lease expired and another trigger took the job over: stop; it resumes from our cursor.
          outcome.status = 'BUSY'
          result.busy.push(def.name)
          stop = true
          break
        }
      }

      if (finished) outcome.status = 'SUCCEEDED'
      else if (outcome.status === 'NOT_REACHED') {
        // Budget spent mid-job: the next call resumes from the stored cursor.
        outcome.status = 'IN_PROGRESS'
        result.hasMore = true
        stop = true
      }
    } finally {
      await releaseJobLease(def.name, holder)
    }
  }

  if (options.set === 'frequent') await pruneFrequentRuns(now)
  return result
}

async function pruneFrequentRuns(now: Date) {
  const cutoff = new Date(now.getTime() - FREQUENT_RUN_RETENTION_DAYS * 86_400_000)
  await prisma.jobRun.deleteMany({
    where: { jobName: { in: JOBS.filter((j) => j.cadence === 'frequent').map((j) => j.name) }, startedAt: { lt: cutoff }, runKey: { contains: 'T' } },
  })
}

// ─── Health (owner view) ─────────────────────────────────────────────────────

export interface JobHealth {
  name: string
  description: string
  movesMoney: boolean
  lastSuccessAt: string | null
  lastRun: {
    runKey: string
    status: JobRunStatus
    startedAt: string
    finishedAt: string | null
    recordsProcessed: number
    recordsFailed: number
    errorMessage: string | null
  } | null
  /** Has run before but not completed within the threshold (never-run jobs are not stale). */
  stale: boolean
  state: JobHealthState
  category: JobCategory
  cadence: JobCadence
}

export interface SchedulerHealth {
  staleAfterHours: number
  jobs: JobHealth[]
  staleJobs: string[]
  failedJobs: string[]
  /** Emails that will not be retried (bounced, or out of attempts) in the last 7 days. */
  undeliverableEmails: number
  /** Emails waiting to be sent for more than an hour (the dispatch job should have sent them). */
  delayedEmails: number
}

export async function getSchedulerHealth(now: Date = new Date(), staleAfterHours = 36): Promise<SchedulerHealth> {
  const jobs: JobHealth[] = []
  for (const def of JOBS) {
    const [lastSuccess, lastRun] = await Promise.all([
      prisma.jobRun.findFirst({
        where: { jobName: def.name, status: JobRunStatus.SUCCEEDED },
        orderBy: { finishedAt: 'desc' },
        select: { finishedAt: true },
      }),
      prisma.jobRun.findFirst({ where: { jobName: def.name }, orderBy: { startedAt: 'desc' } }),
    ])
    const lastSuccessAt = lastSuccess?.finishedAt ?? null
    const health = { lastSuccessAt, lastRunStatus: lastRun?.status ?? null, now, staleAfterHours }
    jobs.push({
      name: def.name,
      description: def.description,
      movesMoney: def.movesMoney,
      lastSuccessAt: lastSuccessAt?.toISOString() ?? null,
      lastRun: lastRun
        ? {
            runKey: lastRun.runKey,
            status: lastRun.status,
            startedAt: lastRun.startedAt.toISOString(),
            finishedAt: lastRun.finishedAt?.toISOString() ?? null,
            recordsProcessed: lastRun.recordsProcessed,
            recordsFailed: lastRun.recordsFailed,
            errorMessage: lastRun.errorMessage,
          }
        : null,
      stale: isJobOverdue(health),
      state: classifyJobHealth(health),
      category: def.category,
      cadence: def.cadence,
    })
  }

  const weekAgo = new Date(now.getTime() - 7 * 86_400_000)
  const hourAgo = new Date(now.getTime() - 3_600_000)
  const [undeliverableEmails, delayedEmails] = await Promise.all([
    prisma.notification.count({
      where: {
        channel: 'EMAIL',
        status: 'FAILED',
        OR: [{ retryable: false }, { attemptCount: { gte: 5 } }],
        updatedAt: { gte: weekAgo },
      },
    }),
    prisma.notification.count({ where: { channel: 'EMAIL', status: 'PENDING', createdAt: { lt: hourAgo } } }),
  ])

  return {
    staleAfterHours,
    jobs,
    staleJobs: jobs.filter((j) => j.stale).map((j) => j.name),
    failedJobs: jobs.filter((j) => j.lastRun?.status === JobRunStatus.FAILED).map((j) => j.name),
    undeliverableEmails,
    delayedEmails,
  }
}
