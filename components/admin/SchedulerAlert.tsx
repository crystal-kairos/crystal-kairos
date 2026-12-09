import Link from 'next/link'
import { Clock } from 'lucide-react'

interface Props {
  alert: { staleJobs: string[]; failedJobs: string[]; undeliverableEmails: number; staleAfterHours: number } | null
}

/** Owner's dashboard notice (P4-04): scheduled jobs not running, failed jobs, undeliverable emails. */
export function SchedulerAlert({ alert }: Props) {
  if (!alert) return null
  const parts: string[] = []
  if (alert.staleJobs.length > 0) {
    parts.push(
      `${alert.staleJobs.length} scheduled job${alert.staleJobs.length === 1 ? ' has' : 's have'} not completed in the last ${alert.staleAfterHours} hours`,
    )
  }
  if (alert.failedJobs.length > 0) {
    parts.push(`${alert.failedJobs.length} job${alert.failedJobs.length === 1 ? '' : 's'} failed on the last run`)
  }
  if (alert.undeliverableEmails > 0) {
    parts.push(`${alert.undeliverableEmails} email${alert.undeliverableEmails === 1 ? '' : 's'} could not be delivered this week`)
  }
  return (
    <div
      role='alert'
      className='mb-4 flex flex-wrap items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200'
    >
      <Clock className='w-4 h-4 shrink-0 mt-0.5' />
      <span className='flex-1'>{parts.join('; ')}. Penalties, reminders and interest may be out of date.</span>
      <Link href='/admin/settings/jobs?status=attention' className='font-semibold underline'>
        Check scheduled jobs
      </Link>
    </div>
  )
}
