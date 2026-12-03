import Link from 'next/link'
import { Landmark } from 'lucide-react'

interface Props {
  alert: { count: number; oldestRequestedAt: string | null } | null
}

/** Owner's dashboard notice (P3-10B, OQ-30): bank charges/interest waiting for approval. */
export function PendingBankPostingsAlert({ alert }: Props) {
  if (!alert || alert.count === 0) return null
  return (
    <div
      role='status'
      className='mb-4 flex flex-wrap items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-900 dark:text-sky-200'
    >
      <Landmark className='w-4 h-4 shrink-0 mt-0.5' />
      <span className='flex-1'>
        {alert.count} bank charge{alert.count === 1 ? ' or interest item is' : 's or interest items are'} waiting for your approval
        {alert.oldestRequestedAt && ` (oldest recorded ${alert.oldestRequestedAt.slice(0, 10)})`}.
      </span>
      <Link href='/admin/reconciliation/bank-postings' className='font-semibold underline'>
        Review
      </Link>
    </div>
  )
}
