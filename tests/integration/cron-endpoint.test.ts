/**
 * P4-04 scheduler endpoint: authentication and request validation. The job runner is mocked so
 * these tests never run whole-database jobs (the runner itself is covered by scheduled-jobs.test.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { runScheduledJobs } = vi.hoisted(() => ({ runScheduledJobs: vi.fn() }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/jobs/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/jobs/registry')>()
  return { ...actual, runScheduledJobs: (...args: unknown[]) => runScheduledJobs(...args) }
})

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/cron/run/route'
import { checkCronAuthorization } from '@/lib/jobs/cron-auth'

const SECRET = 'scheduler-test-secret-0123456789abcdef0123456789'
const saved = process.env.CRON_SECRET

function cronRequest(headers: Record<string, string>, body?: unknown) {
  return new NextRequest('http://localhost/api/cron/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
}

beforeAll(() => {
  process.env.CRON_SECRET = SECRET
})
beforeEach(() => {
  process.env.CRON_SECRET = SECRET
  runScheduledJobs.mockReset()
  runScheduledJobs.mockResolvedValue({ asOf: '2026-12-03', processed: 3, failed: 0, hasMore: false, busy: [], jobs: [] })
})
afterAll(() => {
  process.env.CRON_SECRET = saved
})

describe('P4-04 — POST /api/cron/run', () => {
  it('missing or malformed secret → 401, wrong secret → 403; nothing runs', async () => {
    expect((await POST(cronRequest({}))).status).toBe(401)
    expect((await POST(cronRequest({ authorization: `Basic ${SECRET}` }))).status).toBe(401)
    expect((await POST(cronRequest({ authorization: `Bearer ${SECRET}x` }))).status).toBe(403)
    expect((await POST(cronRequest({ authorization: 'Bearer short' }))).status).toBe(403)
    expect(runScheduledJobs).not.toHaveBeenCalled()
  })

  it('a missing or short server secret refuses every call (503)', async () => {
    delete process.env.CRON_SECRET
    expect((await POST(cronRequest({ authorization: 'Bearer ' }))).status).toBe(503)
    process.env.CRON_SECRET = 'too-short'
    expect((await POST(cronRequest({ authorization: 'Bearer too-short' }))).status).toBe(503)
    expect(runScheduledJobs).not.toHaveBeenCalled()
  })

  it('rejects unknown jobs, bad JSON and fields a caller may not set (date, members)', async () => {
    const auth = { authorization: `Bearer ${SECRET}` }
    expect((await POST(cronRequest(auth, { job: 'drop-tables' }))).status).toBe(400)
    expect((await POST(cronRequest(auth, { job: 'penalties', asOf: '2020-01-01' }))).status).toBe(400)
    expect((await POST(cronRequest(auth, { memberIds: ['x'] }))).status).toBe(400)
    expect((await POST(cronRequest(auth, '{not json'))).status).toBe(400)
    expect(runScheduledJobs).not.toHaveBeenCalled()
  })

  it('runs the daily set by default and passes only set/job/force', async () => {
    const res = await POST(cronRequest({ authorization: `Bearer ${SECRET}` }))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ processed: 3, failed: 0, hasMore: false })
    expect(runScheduledJobs).toHaveBeenCalledWith({ set: undefined, job: undefined, force: undefined, trigger: 'CRON' })

    await POST(cronRequest({ authorization: `bearer ${SECRET}` }, { job: 'penalties', force: true }))
    expect(runScheduledJobs).toHaveBeenLastCalledWith({ set: undefined, job: 'penalties', force: true, trigger: 'MANUAL' })
  })

  it('hides internal errors behind a correlation id', async () => {
    runScheduledJobs.mockRejectedValueOnce(new Error('connection to db-host-1 failed'))
    const res = await POST(cronRequest({ authorization: `Bearer ${SECRET}` }, { set: 'frequent' }))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error).toBe('Scheduler run failed.')
    expect(JSON.stringify(body)).not.toContain('db-host')
    expect(body.correlationId).toBeTruthy()
  })
})

describe('P4-04 — checkCronAuthorization', () => {
  it('compares the bearer token with the secret', () => {
    expect(checkCronAuthorization(`Bearer ${SECRET}`, SECRET)).toBe('OK')
    expect(checkCronAuthorization(`Bearer  ${SECRET} `, SECRET)).toBe('OK')
    expect(checkCronAuthorization(`Bearer ${SECRET.slice(0, -1)}`, SECRET)).toBe('INVALID')
    expect(checkCronAuthorization(null, SECRET)).toBe('MISSING')
    expect(checkCronAuthorization(`Bearer ${SECRET}`, undefined)).toBe('NOT_CONFIGURED')
  })
})
