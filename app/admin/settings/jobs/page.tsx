import Link from 'next/link'
import { AlertCircle, ArrowLeft, Clock } from 'lucide-react'
import { getSchedulerHealthForOwner } from '@/models/admin/scheduler'

function when(iso: string | null): string {
  if (!iso) return 'Never'
  return new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' })
}

const STATUS_STYLE: Record<string, string> = {
  SUCCEEDED: 'text-emerald-700 dark:text-emerald-300',
  RUNNING: 'text-sky-700 dark:text-sky-300',
  FAILED: 'text-error',
}

/** Owner-only view of the scheduled jobs (P4-04): last success per job and the last run. */
const SchedulerJobsPage = async () => {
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
          on missed days by themselves. A job is flagged when it has not completed for {h.staleAfterHours} hours.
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

      <div className='overflow-x-auto rounded-lg border border-outline-variant/30'>
        <table className='w-full text-xs'>
          <thead className='bg-surface-container-low text-left'>
            <tr>
              <th className='p-2 font-semibold'>Job</th>
              <th className='p-2 font-semibold'>Last success</th>
              <th className='p-2 font-semibold'>Last run</th>
              <th className='p-2 font-semibold text-right'>Processed</th>
              <th className='p-2 font-semibold'>Problem</th>
            </tr>
          </thead>
          <tbody>
            {h.jobs.map((j) => (
              <tr key={j.name} className='border-t border-outline-variant/20 align-top'>
                <td className='p-2'>
                  <div className='font-semibold'>
                    {j.name}
                    {j.movesMoney && <span className='ml-1 text-[10px] font-normal text-muted-foreground'>(moves wallet money)</span>}
                  </div>
                  <div className='text-muted-foreground'>{j.description}</div>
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
      </div>
    </div>
  )
}

export default SchedulerJobsPage
