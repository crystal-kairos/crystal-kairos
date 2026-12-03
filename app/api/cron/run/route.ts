import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkCronAuthorization } from '@/lib/jobs/cron-auth'
import { JOB_NAMES, runScheduledJobs, UnknownJobError } from '@/lib/jobs/registry'

/**
 * Scheduler entry point (P4-04). `POST` only, `Authorization: Bearer <CRON_SECRET>`.
 * Body (optional JSON): `{ "set": "daily" | "frequent", "job": "<name>", "force": true }`.
 * Runs within a time budget and returns `{ processed, failed, hasMore }`; the scheduler calls
 * again while `hasMore` is true (see docs/operations/scheduler.md). The date the jobs work as of
 * is always today in Africa/Lagos — callers cannot choose it.
 */
export const maxDuration = 60

const bodySchema = z
  .object({
    set: z.enum(['daily', 'frequent']).optional(),
    job: z.enum(JOB_NAMES as [string, ...string[]]).optional(),
    force: z.boolean().optional(),
  })
  .strict()

export async function POST(req: NextRequest) {
  const auth = checkCronAuthorization(req.headers.get('authorization'), process.env.CRON_SECRET)
  if (auth === 'NOT_CONFIGURED') {
    console.error('Cron endpoint called but CRON_SECRET is missing or too short')
    return NextResponse.json({ error: 'Scheduler is not configured.' }, { status: 503 })
  }
  if (auth === 'MISSING') return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  if (auth === 'INVALID') return NextResponse.json({ error: 'Forbidden.' }, { status: 403 })

  let body: unknown = {}
  const text = await req.text()
  if (text.trim()) {
    try {
      body = JSON.parse(text)
    } catch {
      return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 })
    }
  }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request.', allowedJobs: JOB_NAMES }, { status: 400 })
  }

  try {
    const result = await runScheduledJobs({
      set: parsed.data.set,
      job: parsed.data.job,
      force: parsed.data.force,
      trigger: parsed.data.force ? 'MANUAL' : 'CRON',
    })
    return NextResponse.json(result, { status: 200 })
  } catch (error) {
    if (error instanceof UnknownJobError) return NextResponse.json({ error: error.message }, { status: 400 })
    const correlationId = randomUUID()
    console.error('Cron run failed', { correlationId, error: (error as Error)?.message })
    return NextResponse.json({ error: 'Scheduler run failed.', correlationId }, { status: 500 })
  }
}
