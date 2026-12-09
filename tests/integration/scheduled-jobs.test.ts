/**
 * P4-04 scheduled jobs against a real PostgreSQL database: the protected endpoint, leases, cursors,
 * retries, and catch-up after an outage (penalties, interest recognition, penalty notices, reminders).
 *
 * Real jobs run scoped to this file's members (`memberIds`) and on dates in a random future year,
 * so they never touch other suites' data and re-runs of this file never collide.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

import { prisma } from '@/lib/prisma'
import {
  JobRunStatus,
  LoanStatus,
  NotificationChannel,
  NotificationEventType,
  PaymentPeriodStatus,
  PenaltyCapType,
  UserRole,
} from '@/generated/prisma/enums'
import { parseDateOnly } from '@/lib/domain/dates'
import {
  acquireJobLease,
  getJob,
  getSchedulerHealth,
  JOBS,
  releaseJobLease,
  runScheduledJobs,
  type JobDefinition,
} from '@/lib/jobs/registry'

const prefix = `p404-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
const YEAR = 2031 + Math.floor(Math.random() * 60)
const d = (mmdd: string) => `${YEAR}-${mmdd}`

let seq = 0
async function createMember() {
  seq += 1
  const u = await prisma.user.create({
    data: { email: `${prefix}-m${seq}@example.test`, name: `P404 Member ${seq}`, role: UserRole.USER, isActive: true },
  })
  return u.id
}

/** An ACTIVE loan with one instalment (₦30,000 + ₦8,700 interest) due on `dueDate`. */
async function createLoan(memberId: string, dueDate: string) {
  const loan = await prisma.loan.create({
    data: {
      userId: memberId,
      requestedAmount: 300000,
      approvedAmount: 300000,
      duration: 10,
      interestRate: 2.9,
      purpose: 'Business expansion',
      status: LoanStatus.ACTIVE,
      disbursedAt: parseDateOnly(dueDate),
      latePenaltyDailyPercent: 0.5,
      penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
      penaltyCapValue: 10,
    },
  })
  const instalment = await prisma.loanInstalment.create({
    data: {
      loanId: loan.id,
      instalmentNumber: 1,
      dueDate: parseDateOnly(dueDate),
      principalDue: 30000,
      interestDue: 8700,
      status: PaymentPeriodStatus.PENDING,
    },
  })
  return { loan, instalment }
}

/** A fake job over `items` (ids), recording every item it handles. */
function fakeJob(name: string, items: string[], handled: string[], opts: { failTimes?: number } = {}): JobDefinition {
  let failures = 0
  return {
    name,
    category: 'MEMBERS',
    cadence: 'daily',
    description: 'test',
    movesMoney: false,
    step: async (ctx) => {
      if (failures < (opts.failTimes ?? 0)) {
        failures++
        throw new Error(`boom ${failures} for someone@example.test account 0123456789`)
      }
      const rest = items.filter((i) => !ctx.cursor || i > ctx.cursor)
      const batch = rest.slice(0, ctx.limit)
      handled.push(...batch)
      return {
        processed: batch.length,
        nextCursor: batch.length < rest.length ? batch[batch.length - 1] : null,
        counts: { handled: batch.length },
      }
    },
  }
}

/** A clock that advances `stepMs` every time it is read. */
function steppingClock(stepMs: number) {
  let t = 1_000_000
  return () => (t += stepMs)
}

afterAll(async () => {
  await prisma.$disconnect()
})

describe('P4-04 — registry: leases, cursors, retries', () => {
  it('only one holder gets a lease; it can be renewed by its holder and taken over after it expires', async () => {
    const job = `${prefix}-lease`
    const now = new Date()
    expect(await acquireJobLease(job, 'A', now, 60_000)).toBe(true)
    expect(await acquireJobLease(job, 'B', now, 60_000)).toBe(false)
    expect(await acquireJobLease(job, 'A', new Date(now.getTime() + 1000), 60_000)).toBe(true)
    expect(await acquireJobLease(job, 'B', new Date(now.getTime() + 120_000), 60_000)).toBe(true)
    await releaseJobLease(job, 'A') // not the holder any more: no effect
    expect(await acquireJobLease(job, 'A', new Date(now.getTime() + 121_000), 60_000)).toBe(false)
    await releaseJobLease(job, 'B')
    expect(await acquireJobLease(job, 'A', new Date(now.getTime() + 121_000), 60_000)).toBe(true)
    await releaseJobLease(job, 'A')
  })

  it('a batch larger than the time budget resumes from the cursor and finishes without duplicates; reruns do nothing', async () => {
    const items = Array.from({ length: 23 }, (_, i) => `item-${String(i).padStart(3, '0')}`)
    const handled: string[] = []
    const job = fakeJob(`${prefix}-batch`, items, handled)
    const asOf = d('01-10')
    // Each clock read costs 10 ms and the budget is 60 ms: one call handles a few batches of 5.
    const first = await runScheduledJobs({ jobs: [job], asOf, batchSize: 5, budgetMs: 60, clock: steppingClock(10), trigger: 'TEST' })
    expect(first.hasMore).toBe(true)
    expect(first.jobs[0].status).toBe('IN_PROGRESS')
    const mid = await prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: job.name, runKey: asOf } } })
    expect(mid.status).toBe(JobRunStatus.RUNNING)
    expect(mid.cursor).toBe(handled[handled.length - 1])
    expect(handled.length).toBeLessThan(items.length)

    let calls = 1
    let res = first
    while (res.hasMore && calls < 20) {
      res = await runScheduledJobs({ jobs: [job], asOf, batchSize: 5, budgetMs: 60, clock: steppingClock(10), trigger: 'TEST' })
      calls++
    }
    expect(res.hasMore).toBe(false)
    expect(calls).toBeGreaterThan(1)
    expect(handled).toEqual(items) // each exactly once, in order
    const done = await prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: job.name, runKey: asOf } } })
    expect(done).toMatchObject({ status: JobRunStatus.SUCCEEDED, recordsProcessed: 23, invocations: calls })
    expect(done.metadata).toMatchObject({ counts: { handled: 23 } })

    // Rerun for the same day: nothing is processed again.
    const again = await runScheduledJobs({ jobs: [job], asOf, batchSize: 5, trigger: 'TEST' })
    expect(again.jobs[0].status).toBe('ALREADY_DONE')
    expect(handled).toHaveLength(23)
  })

  it('an overlapping trigger cannot process a job whose lease is held, and stops there', async () => {
    const handledA: string[] = []
    const handledB: string[] = []
    const jobA = fakeJob(`${prefix}-busy-a`, ['x'], handledA)
    const jobB = fakeJob(`${prefix}-busy-b`, ['y'], handledB)
    await acquireJobLease(jobA.name, 'other-trigger', new Date(), 60_000)
    const res = await runScheduledJobs({ jobs: [jobA, jobB], asOf: d('01-11'), trigger: 'TEST' })
    expect(res.busy).toEqual([jobA.name])
    expect(res.hasMore).toBe(false)
    expect(res.jobs.map((j) => j.status)).toEqual(['BUSY', 'NOT_REACHED'])
    expect(handledA).toEqual([])
    expect(handledB).toEqual([])
    await releaseJobLease(jobA.name, 'other-trigger')
  })

  it('retries a failing job up to 3 times, records a redacted error, and keeps running later jobs', async () => {
    const handled: string[] = []
    const okHandled: string[] = []
    const flaky = fakeJob(`${prefix}-flaky`, ['a', 'b'], handled, { failTimes: 1 })
    const broken = fakeJob(`${prefix}-broken`, ['a'], [], { failTimes: 99 })
    const ok = fakeJob(`${prefix}-ok`, ['z'], okHandled)
    const asOf = d('01-12')

    const r1 = await runScheduledJobs({ jobs: [flaky, broken, ok], asOf, trigger: 'TEST' })
    expect(r1.jobs.map((j) => j.status)).toEqual(['RETRYING', 'RETRYING', 'SUCCEEDED'])
    expect(r1.hasMore).toBe(true)
    expect(okHandled).toEqual(['z'])
    const run = await prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: broken.name, runKey: asOf } } })
    expect(run.errorMessage).toContain('boom')
    expect(run.errorMessage).not.toContain('someone@example.test')
    expect(run.errorMessage).not.toContain('0123456789')

    const r2 = await runScheduledJobs({ jobs: [flaky, broken, ok], asOf, trigger: 'TEST' })
    expect(r2.jobs.map((j) => j.status)).toEqual(['SUCCEEDED', 'RETRYING', 'ALREADY_DONE'])
    expect(handled).toEqual(['a', 'b'])
    const r3 = await runScheduledJobs({ jobs: [flaky, broken, ok], asOf, trigger: 'TEST' })
    expect(r3.jobs.map((j) => j.status)).toEqual(['ALREADY_DONE', 'FAILED', 'ALREADY_DONE'])
    expect(r3.hasMore).toBe(false)
    const failed = await prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: broken.name, runKey: asOf } } })
    expect(failed).toMatchObject({ status: JobRunStatus.FAILED, attempts: 3 })
  })

  it('a new day supersedes an unfinished run of an earlier day', async () => {
    const items = ['a', 'b', 'c', 'd']
    const handled: string[] = []
    const job = fakeJob(`${prefix}-supersede`, items, handled)
    await runScheduledJobs({ jobs: [job], asOf: d('02-01'), batchSize: 1, budgetMs: 30, clock: steppingClock(10), trigger: 'TEST' })
    const old = await prisma.jobRun.findUniqueOrThrow({ where: { jobName_runKey: { jobName: job.name, runKey: d('02-01') } } })
    expect(old.status).toBe(JobRunStatus.RUNNING)
    await runScheduledJobs({ jobs: [job], asOf: d('02-02'), trigger: 'TEST' })
    const after = await prisma.jobRun.findUniqueOrThrow({ where: { id: old.id } })
    expect(after.status).toBe(JobRunStatus.FAILED)
    expect(after.errorMessage).toContain('Superseded')
  })

  it('works as of the Lagos calendar day: 23:30 UTC is already the next day in Lagos', async () => {
    const seen: string[] = []
    const job: JobDefinition = {
      name: `${prefix}-midnight`,
      category: 'MEMBERS',
      cadence: 'daily',
      description: 'test',
      movesMoney: false,
      step: async (ctx) => {
        seen.push(ctx.asOf)
        return { processed: 0, nextCursor: null }
      },
    }
    await runScheduledJobs({ jobs: [job], now: new Date(`${d('05-31')}T22:59:00Z`), trigger: 'TEST' })
    await runScheduledJobs({ jobs: [job], now: new Date(`${d('05-31')}T23:30:00Z`), trigger: 'TEST' })
    expect(seen).toEqual([d('05-31'), d('06-01')])
  })

  it('daily set order: wallet auto-apply is the only money mover and comes before penalties; reminders and email dispatch last', () => {
    const names = JOBS.map((j) => j.name)
    expect(JOBS.filter((j) => j.movesMoney).map((j) => j.name)).toEqual(['wallet-auto-apply'])
    expect(names.indexOf('interest-recognition')).toBeLessThan(names.indexOf('penalties'))
    expect(names.indexOf('wallet-auto-apply')).toBeLessThan(names.indexOf('penalties'))
    expect(names.indexOf('penalties')).toBeLessThan(names.indexOf('recovery-cases'))
    expect(names.indexOf('recovery-cases')).toBeLessThan(names.indexOf('savings-accrual'))
    expect(names.slice(-3)).toEqual(['penalty-notices', 'due-reminders', 'notification-dispatch'])
  })
})

describe('P4-04 — catch-up after an outage', () => {
  const realJobs = () => ['interest-recognition', 'penalties', 'penalty-notices', 'due-reminders'].map((n) => getJob(n)!)

  it('back-fills exactly the missing penalty days, recognises interest once and sends one penalty digest per run', async () => {
    const memberId = await createMember()
    const { instalment } = await createLoan(memberId, d('03-01'))
    const opts = { jobs: realJobs(), memberIds: [memberId], force: true, trigger: 'TEST' as const }

    // Due date: the member is reminded (once), nothing is charged.
    await runScheduledJobs({ ...opts, asOf: d('03-01') })
    // Day +7 (end of grace): no penalty yet, no second reminder.
    await runScheduledJobs({ ...opts, asOf: d('03-08') })
    expect(await prisma.loanPenaltyAccrual.count({ where: { loanInstalmentId: instalment.id } })).toBe(0)

    // Day +8: first penalty day.
    await runScheduledJobs({ ...opts, asOf: d('03-09') })
    const accruals1 = await prisma.loanPenaltyAccrual.findMany({ where: { loanInstalmentId: instalment.id, reversedAt: null } })
    expect(accruals1.map((a) => a.penaltyDate.toISOString().slice(0, 10))).toEqual([d('03-09')])

    // Scheduler down for three days; the next run back-fills 10, 11 and 12 March once.
    const res = await runScheduledJobs({ ...opts, asOf: d('03-12') })
    expect(res.hasMore).toBe(false)
    const accruals2 = await prisma.loanPenaltyAccrual.findMany({
      where: { loanInstalmentId: instalment.id, reversedAt: null },
      orderBy: { penaltyDate: 'asc' },
    })
    expect(accruals2.map((a) => a.penaltyDate.toISOString().slice(0, 10))).toEqual([d('03-09'), d('03-10'), d('03-11'), d('03-12')])

    // Running the same day again (even forced) adds nothing.
    await runScheduledJobs({ ...opts, asOf: d('03-12') })
    expect(await prisma.loanPenaltyAccrual.count({ where: { loanInstalmentId: instalment.id } })).toBe(4)

    // Interest was recognised exactly once.
    const interestEntries = await prisma.journalEntry.count({ where: { idempotencyKey: `loan-interest-due:${instalment.id}` } })
    expect(interestEntries).toBe(1)

    // One digest for 9 March, one for 10–12 March; the rerun did not send another.
    const digests = await prisma.notification.findMany({
      where: { recipientId: memberId, type: NotificationEventType.PENALTY_CHARGED, channel: NotificationChannel.IN_APP },
      orderBy: { createdAt: 'asc' },
    })
    expect(digests).toHaveLength(2)
    expect(digests[0].body).toContain(`on ${d('03-09')}`)
    expect(digests[1].body).toContain(`for 3 days (${d('03-10')} to ${d('03-12')})`)

    // Only the due-date reminder; from day +8 the penalty notices take over.
    const reminders = await prisma.notification.findMany({
      where: { recipientId: memberId, type: NotificationEventType.DUE_DATE_UPCOMING, channel: NotificationChannel.IN_APP },
    })
    expect(reminders).toHaveLength(1)
    expect(reminders[0].body).toContain('is due today')
  })

  it('sends the reminder 3 days ahead and the due reminder still relevant after an outage, each once', async () => {
    const memberId = await createMember()
    await createLoan(memberId, d('06-10'))
    const opts = { jobs: [getJob('due-reminders')!], memberIds: [memberId], force: true, trigger: 'TEST' as const }
    const reminders = () =>
      prisma.notification.findMany({
        where: { recipientId: memberId, type: NotificationEventType.DUE_DATE_UPCOMING, channel: NotificationChannel.IN_APP },
        orderBy: { createdAt: 'asc' },
      })

    await runScheduledJobs({ ...opts, asOf: d('06-05') })
    expect(await reminders()).toHaveLength(0)

    await runScheduledJobs({ ...opts, asOf: d('06-07') }) // due date − 3
    let rows = await reminders()
    expect(rows).toHaveLength(1)
    expect(rows[0].title).toBe('Upcoming payments and requests')
    expect(rows[0].body).toContain('is due on 10 Jun')

    // Down on 8–11 June; on the 12th (day +2) the due reminder is still relevant and sent once.
    await runScheduledJobs({ ...opts, asOf: d('06-12') })
    await runScheduledJobs({ ...opts, asOf: d('06-12') })
    rows = await reminders()
    expect(rows).toHaveLength(2)
    expect(rows[1].title).toBe('Payment due')
    expect(rows[1].body).toContain('was due on 10 Jun')
    expect(rows[1].body).toContain('Please pay by 17 Jun')
    // Email copies are queued for the dispatch job (one per notice).
    expect(
      await prisma.notification.count({
        where: { recipientId: memberId, type: NotificationEventType.DUE_DATE_UPCOMING, channel: NotificationChannel.EMAIL },
      }),
    ).toBe(2)
  })
})

describe('P4-04 — owner monitoring', () => {
  it('flags jobs whose last success is older than the threshold', async () => {
    const health = await getSchedulerHealth(new Date(Date.now() + 365 * 86_400_000), 36)
    expect(health.jobs.map((j) => j.name)).toEqual(JOBS.map((j) => j.name))
    // A job no run has reached yet (added after the last run) waits for its first run instead of
    // raising the overdue alert; every job that has run before is overdue a year later.
    const everRun = health.jobs.filter((j) => j.lastRun !== null).map((j) => j.name)
    expect(everRun.length).toBeGreaterThan(0)
    expect(health.staleJobs).toEqual(everRun)
    for (const j of health.jobs.filter((x) => x.lastRun === null)) expect(j.state).toBe('WAITING_FIRST_RUN')
    const fresh = await getSchedulerHealth(new Date(), 36)
    // penalties succeeded in the catch-up tests above.
    expect(fresh.staleJobs).not.toContain('penalties')
    expect(fresh.jobs.find((j) => j.name === 'penalties')?.lastRun?.status).toBe(JobRunStatus.SUCCEEDED)
  })
})
