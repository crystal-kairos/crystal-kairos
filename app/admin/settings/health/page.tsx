import Link from 'next/link'
import { AlertCircle, ArrowLeft, CheckCircle2, HeartPulse } from 'lucide-react'
import { getSystemHealthForOwner } from '@/models/admin/system-health'
import { formatDateTime } from '@/lib/domain/format-date'
import {
  AUTH_WINDOW_HOURS,
  HEALTH_AREA_LABEL,
  HEALTH_THRESHOLDS,
  HEALTH_WINDOW_DAYS,
  type HealthArea,
} from '@/lib/domain/system-health'

export const dynamic = 'force-dynamic'

const SEVERITY_STYLE = {
  critical: 'border-error/30 bg-error/10 text-error',
  warning: 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200',
} as const

/** Owner-only operations health (P5-05). Counts only — no personal data. */
const SystemHealthPage = async () => {
  const res = await getSystemHealthForOwner()
  if (!res.success || !res.data) {
    return (
      <div className='bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs'>
        <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
        <span>{res.error || 'Only the owner can view system health.'}</span>
      </div>
    )
  }
  const { counts: c, issues, checkedAt } = res.data
  const flagged = new Set<HealthArea>(issues.map((i) => i.area))

  const rows: Array<{ area: HealthArea; label: string; value: string; note: string }> = [
    {
      area: 'jobs',
      label: 'Scheduled jobs failed / overdue',
      value: `${c.failedJobs.length} / ${c.staleJobs.length}`,
      note: `Overdue after ${c.staleAfterHours} h without a success`,
    },
    {
      area: 'email',
      label: 'Emails undeliverable / delayed',
      value: `${c.undeliverableEmails} / ${c.delayedEmails}`,
      note: `Undeliverable in ${HEALTH_WINDOW_DAYS} days; delayed > 1 h`,
    },
    {
      area: 'payments',
      label: 'Receipts rejected',
      value: `${c.rejectedReceipts}`,
      note: `${c.membersWithRepeatedRejections} member(s) with ${HEALTH_THRESHOLDS.rejectionsPerMember}+ rejections in ${HEALTH_WINDOW_DAYS} days`,
    },
    {
      area: 'ledger',
      label: 'Unbalanced postings refused',
      value: `${c.unbalancedJournalAttempts}`,
      note: `Last ${HEALTH_WINDOW_DAYS} days; any number above 0 is a bug`,
    },
    {
      area: 'storage',
      label: 'Cloudinary upload/download failures',
      value: `${c.storageErrors}`,
      note: `Last ${HEALTH_WINDOW_DAYS} days`,
    },
    {
      area: 'auth',
      label: 'Failed sign-ins / lockouts',
      value: `${c.signInFailures} / ${c.lockouts}`,
      note: `Last ${AUTH_WINDOW_HOURS} h; most from one address: ${c.maxFailuresFromOneSource}`,
    },
    {
      area: 'auth',
      label: 'Failed MFA codes / step-ups',
      value: `${c.mfaChallengeFailures} / ${c.stepUpFailures}`,
      note: `Last ${AUTH_WINDOW_HOURS} h`,
    },
    {
      area: 'config',
      label: 'Production settings',
      value: c.environment
        ? `${c.environment.missing.length + c.environment.invalid.length + c.environment.forbidden.length} problem(s)`
        : 'Not checked',
      note: c.environment ? 'Names only; run pnpm env:check for details' : 'Checked on the production deployment only',
    },
  ]

  return (
    <div className='flex flex-col gap-6 w-full py-2'>
      <div>
        <Link href='/admin/settings' className='text-xs font-semibold text-primary flex items-center gap-1 mb-2'>
          <ArrowLeft className='w-3.5 h-3.5' /> Settings
        </Link>
        <h2 className='text-2xl font-bold font-heading text-primary leading-tight flex items-center gap-2'>
          <HeartPulse className='w-6 h-6' /> System health
        </h2>
        <p className='text-muted-foreground text-xs mt-1 max-w-3xl'>
          Problems the platform has noticed by itself: failed jobs, undelivered emails, repeated receipt rejections,
          refused ledger postings, file-storage failures and unusual sign-in activity. Checked {formatDateTime(checkedAt)}.
          What to do about each is in the incident-response runbook (docs/operations/incident-response.md).
        </p>
      </div>

      {issues.length === 0 ? (
        <div role='status' className='flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-900 dark:text-emerald-200'>
          <CheckCircle2 className='w-4 h-4 shrink-0' /> Nothing needs attention.
        </div>
      ) : (
        <ul className='space-y-2' aria-label='Issues'>
          {issues.map((i) => (
            <li key={`${i.area}-${i.message}`} className={`rounded-lg border p-3 text-sm ${SEVERITY_STYLE[i.severity]}`}>
              <div className='text-[11px] font-semibold uppercase tracking-wide opacity-80'>
                {i.severity === 'critical' ? 'Act now' : 'Check'} · {HEALTH_AREA_LABEL[i.area]}
              </div>
              <p className='break-words'>{i.message}</p>
              <Link href={i.href} className='text-xs font-semibold underline'>
                Look into it
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className='rounded-lg border border-outline-variant/30 overflow-hidden'>
        <dl className='divide-y divide-outline-variant/20 text-xs'>
          {rows.map((r) => (
            <div key={r.label} className='grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-1 p-3'>
              <dt>
                <span className='font-semibold'>{r.label}</span>
                <span className='block text-muted-foreground'>{r.note}</span>
              </dt>
              <dd className={`font-semibold sm:text-right ${flagged.has(r.area) ? 'text-error' : ''}`}>{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}

export default SystemHealthPage
