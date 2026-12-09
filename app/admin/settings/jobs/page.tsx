import Link from 'next/link'
import { AlertCircle, ArrowLeft, Clock } from 'lucide-react'
import { getSchedulerHealthForOwner } from '@/models/admin/scheduler'
import { formatDateTime } from '@/lib/domain/format-date'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import {
  JOB_CATEGORIES,
  JOB_CATEGORY_LABEL,
  JOB_STATUS_FILTERS,
  matchesJobStatusFilter,
  parseJobCategoryFilter,
  parseJobStatusFilter,
  type JobCategory,
  type JobHealthState,
  type JobStatusFilter,
} from '@/lib/domain/job-health'

type CadenceFilter = 'all' | 'daily' | 'frequent'

interface PageProps {
  searchParams: Promise<{ status?: string; category?: string; runs?: string }>
}

const STATE_LABEL: Record<JobHealthState, string> = {
  OK: 'OK',
  RUNNING: 'Running',
  FAILED: 'Failed',
  OVERDUE: 'Overdue',
  WAITING_FIRST_RUN: 'Waiting for first run',
}

const STATE_BADGE: Record<JobHealthState, string> = {
  OK: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  RUNNING: 'bg-sky-500/10 text-sky-800 dark:text-sky-300 border-sky-500/30',
  FAILED: 'bg-error/10 text-error border-error/30',
  OVERDUE: 'bg-error/10 text-error border-error/30',
  WAITING_FIRST_RUN: 'bg-surface-container-high text-muted-foreground border-outline-variant/40',
}

function filterHref(current: { status: JobStatusFilter; category: JobCategory | 'all'; runs: CadenceFilter }, change: Partial<typeof current>): string {
  const next = { ...current, ...change }
  const params = new URLSearchParams()
  if (next.status !== 'all') params.set('status', next.status)
  if (next.category !== 'all') params.set('category', next.category)
  if (next.runs !== 'all') params.set('runs', next.runs)
  const qs = params.toString()
  return qs ? `/admin/settings/jobs?${qs}` : '/admin/settings/jobs'
}

function Pill({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? 'true' : undefined}
      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
        active
          ? 'bg-primary text-on-primary border-primary'
          : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant/40 hover:bg-surface-container-low'
      }`}
    >
      {children}
    </Link>
  )
}

function when(iso: string | null): string {
  return iso ? formatDateTime(iso) : 'Never'
}

const STATUS_STYLE: Record<string, string> = {
  SUCCEEDED: 'text-emerald-700 dark:text-emerald-300',
  RUNNING: 'text-sky-700 dark:text-sky-300',
  FAILED: 'text-error',
}

/** Owner-only view of the scheduled jobs (P4-04): last success per job and the last run. */
const SchedulerJobsPage = async ({ searchParams }: PageProps) => {
  const sp = await searchParams
  const filters = {
    status: parseJobStatusFilter(sp.status),
    category: parseJobCategoryFilter(sp.category),
    runs: (sp.runs === 'daily' || sp.runs === 'frequent' ? sp.runs : 'all') as CadenceFilter,
  }
  const res = await getSchedulerHealthForOwner()
  if (!res.success || !res.data) {
    return (
      <div className='bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs'>
        <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
        <span>{res.error || 'Only the owner can view scheduled jobs.'}</span>
      </div>
    )
  }
  const h = res.data
  const byCategoryAndRuns = h.jobs.filter(
    (j) => (filters.category === 'all' || j.category === filters.category) && (filters.runs === 'all' || j.cadence === filters.runs),
  )
  const shown = byCategoryAndRuns.filter((j) => matchesJobStatusFilter(j.state, filters.status))
  const statusCount = (f: JobStatusFilter) => byCategoryAndRuns.filter((j) => matchesJobStatusFilter(j.state, f)).length
  const categories = JOB_CATEGORIES.filter((c) => h.jobs.some((j) => j.category === c))

  return (
    <div className='flex flex-col gap-6 w-full py-2'>
      <div>
        <Link href='/admin/settings' className='text-xs font-semibold text-primary flex items-center gap-1 mb-2'>
          <ArrowLeft className='w-3.5 h-3.5' /> Settings
        </Link>
        <h2 className='text-2xl font-bold font-heading text-primary leading-tight flex items-center gap-2'>
          <Clock className='w-6 h-6' /> Scheduled jobs
        </h2>
        <p className='text-muted-foreground text-xs mt-1 max-w-3xl'>
          These jobs run every day (and email dispatch every hour) from the GitHub Actions scheduler. They catch up
          on missed days by themselves. A job is flagged when it has not completed for {h.staleAfterHours} hours. A
          newly added job shows &ldquo;Waiting for first run&rdquo; until the next scheduled run reaches it (daily
          jobs at 00:17 Lagos time, with a safety re-run at 06:47).
          Only the wallet auto-apply job moves money (wallet → due loans and e-ajo); none of them executes recovery.
        </p>
      </div>

      {(h.undeliverableEmails > 0 || h.delayedEmails > 0) && (
        <div role='status' className='rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200'>
          {h.undeliverableEmails > 0 && (
            <p>
              {h.undeliverableEmails} email{h.undeliverableEmails === 1 ? '' : 's'} could not be delivered in the last 7
              days (bounced or out of retries). The in-app copy is still on the member&apos;s notifications page.
            </p>
          )}
          {h.delayedEmails > 0 && (
            <p>
              {h.delayedEmails} email{h.delayedEmails === 1 ? ' has' : 's have'} been waiting more than an hour to be sent —
              check that the hourly email dispatch is running.
            </p>
          )}
        </div>
      )}

      <nav aria-label='Filter jobs' className='flex flex-col gap-3'>
        <div className='flex items-center gap-2 min-w-0'>
          <span className='text-xs font-semibold text-muted-foreground w-14 shrink-0'>Status</span>
          <HorizontalScrollStrip activeKey={filters.status}>
            {JOB_STATUS_FILTERS.map((f) => (
              <Pill key={f.value} href={filterHref(filters, { status: f.value })} active={filters.status === f.value}>
                {f.label}
                <span className='opacity-70'>{statusCount(f.value)}</span>
              </Pill>
            ))}
          </HorizontalScrollStrip>
        </div>
        <div className='flex items-center gap-2 min-w-0'>
          <span className='text-xs font-semibold text-muted-foreground w-14 shrink-0'>Area</span>
          <HorizontalScrollStrip activeKey={filters.category}>
            <Pill href={filterHref(filters, { category: 'all' })} active={filters.category === 'all'}>
              All areas
            </Pill>
            {categories.map((c) => (
              <Pill key={c} href={filterHref(filters, { category: c })} active={filters.category === c}>
                {JOB_CATEGORY_LABEL[c]}
              </Pill>
            ))}
          </HorizontalScrollStrip>
        </div>
        <div className='flex items-center gap-2 min-w-0'>
          <span className='text-xs font-semibold text-muted-foreground w-14 shrink-0'>Runs</span>
          <HorizontalScrollStrip activeKey={filters.runs}>
            <Pill href={filterHref(filters, { runs: 'all' })} active={filters.runs === 'all'}>
              Daily and hourly
            </Pill>
            <Pill href={filterHref(filters, { runs: 'daily' })} active={filters.runs === 'daily'}>
              Daily
            </Pill>
            <Pill href={filterHref(filters, { runs: 'frequent' })} active={filters.runs === 'frequent'}>
              Hourly
            </Pill>
          </HorizontalScrollStrip>
        </div>
      </nav>

      <p className='text-xs text-muted-foreground' aria-live='polite'>
        Showing {shown.length} of {h.jobs.length} jobs
        {shown.length !== h.jobs.length && (
          <>
            {' · '}
            <Link href='/admin/settings/jobs' scroll={false} className='font-semibold text-primary underline'>
              Clear filters
            </Link>
          </>
        )}
      </p>

      {/* Mobile stacked cards */}
      <div className='md:hidden space-y-2.5'>
        {shown.length === 0 ? (
          <div className='rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground'>
            No jobs match these filters.
          </div>
        ) : (
          shown.map((j) => (
            <div key={j.name} className='rounded-lg border border-outline-variant/30 bg-surface-container-lowest p-3.5 space-y-2 text-xs'>
              <div className='flex items-start justify-between gap-2'>
                <div className='min-w-0'>
                  <div className='font-semibold text-primary break-words'>
                    {j.name}
                  </div>
                  <div className='text-[11px] text-muted-foreground mt-0.5'>
                    {JOB_CATEGORY_LABEL[j.category]} · {j.cadence === 'frequent' ? 'hourly' : 'daily'}
                    {j.movesMoney ? ' · moves wallet money' : ''}
                  </div>
                </div>
                <span className={`shrink-0 inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATE_BADGE[j.state]}`}>
                  {STATE_LABEL[j.state]}
                </span>
              </div>
              <p className='text-muted-foreground'>{j.description}</p>
              <div className='grid grid-cols-2 gap-2 pt-2 border-t border-outline-variant/15 text-[11px]'>
                <div>
                  <span className='text-muted-foreground block'>Last success</span>
                  <span className={j.stale ? 'text-error font-semibold' : 'font-medium'}>
                    {when(j.lastSuccessAt)}
                  </span>
                </div>
                <div>
                  <span className='text-muted-foreground block'>Last run</span>
                  {j.lastRun ? (
                    <span className={STATUS_STYLE[j.lastRun.status] ?? ''}>
                      {j.lastRun.status} ({j.lastRun.recordsProcessed} processed)
                    </span>
                  ) : (
                    <span>—</span>
                  )}
                </div>
              </div>
              {j.lastRun?.errorMessage ? (
                <p className='text-error text-[11px] break-words'>{j.lastRun.errorMessage}</p>
              ) : null}
            </div>
          ))
        )}
      </div>

      <div className='hidden md:block rounded-lg border border-outline-variant/30 overflow-hidden'>
        <ScrollableTable>
          <table className='w-full text-xs'>
            <thead className='bg-surface-container-low text-left'>
              <tr>
                <th className='p-2 font-semibold'>Job</th>
                <th className='p-2 font-semibold'>Status</th>
                <th className='p-2 font-semibold'>Last success</th>
                <th className='p-2 font-semibold'>Last run</th>
                <th className='p-2 font-semibold text-right'>Processed</th>
                <th className='p-2 font-semibold'>Problem</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={6} className='p-4 text-center text-muted-foreground'>
                    No jobs match these filters.
                  </td>
                </tr>
              )}
              {shown.map((j) => (
                <tr key={j.name} className='border-t border-outline-variant/20 align-top'>
                  <td className='p-2'>
                    <div className='font-semibold'>
                      {j.name}
                      {j.movesMoney && <span className='ml-1 text-[10px] font-normal text-muted-foreground'>(moves wallet money)</span>}
                    </div>
                    <div className='text-muted-foreground'>{j.description}</div>
                    <div className='text-[10px] text-muted-foreground mt-0.5'>
                      {JOB_CATEGORY_LABEL[j.category]} · {j.cadence === 'frequent' ? 'hourly' : 'daily'}
                    </div>
                  </td>
                  <td className='p-2 whitespace-nowrap'>
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATE_BADGE[j.state]}`}>
                      {STATE_LABEL[j.state]}
                    </span>
                    {j.state === 'WAITING_FIRST_RUN' && (
                      <div className='text-muted-foreground mt-1'>{j.cadence === 'frequent' ? 'Next hourly run' : 'Next daily run, 00:17'}</div>
                    )}
                  </td>
                  <td className={`p-2 whitespace-nowrap ${j.stale ? 'text-error font-semibold' : ''}`}>
                    {when(j.lastSuccessAt)}
                    {j.stale && <div className='font-normal'>Overdue</div>}
                  </td>
                  <td className='p-2 whitespace-nowrap'>
                    {j.lastRun ? (
                      <>
                        <span className={STATUS_STYLE[j.lastRun.status] ?? ''}>{j.lastRun.status}</span>
                        <div className='text-muted-foreground'>{j.lastRun.runKey}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className='p-2 text-right'>
                    {j.lastRun ? j.lastRun.recordsProcessed : '—'}
                    {j.lastRun && j.lastRun.recordsFailed > 0 && <div className='text-error'>{j.lastRun.recordsFailed} failed</div>}
                  </td>
                  <td className='p-2 text-error max-w-xs break-words'>{j.lastRun?.errorMessage ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
      </div>
    </div>
  )
}

export default SchedulerJobsPage
