import Link from 'next/link'
import { ShieldAlert } from 'lucide-react'
import type { HealthIssue } from '@/lib/domain/system-health'

interface Props {
  issues: HealthIssue[] | null
}

/**
 * Owner's dashboard notice (P5-05): ledger, storage, receipt-rejection, sign-in and configuration
 * problems. Jobs and email stay on the P4-04 `SchedulerAlert`. Shows counts only.
 */
export function SystemHealthAlert({ issues }: Props) {
  if (!issues || issues.length === 0) return null
  const critical = issues.some((i) => i.severity === 'critical')
  const tone = critical
    ? 'border-error/30 bg-error/10 text-error'
    : 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200'
  return (
    <div role='alert' className={`mb-4 flex flex-wrap items-start gap-2 rounded-lg border p-3 text-sm ${tone}`}>
      <ShieldAlert className='w-4 h-4 shrink-0 mt-0.5' />
      <div className='flex-1 min-w-0 space-y-1'>
        {issues.slice(0, 3).map((i) => (
          <p key={`${i.area}-${i.message}`} className='break-words'>
            {i.message}
          </p>
        ))}
        {issues.length > 3 && <p>and {issues.length - 3} more.</p>}
      </div>
      <Link href='/admin/settings/health' className='font-semibold underline'>
        Open system health
      </Link>
    </div>
  )
}
