import Link from 'next/link'
import { Clock } from 'lucide-react'
import { formatCurrency } from '@/lib/formatter'

interface Props {
  alert: { alertDays: number; count: number; totalAmount: string; oldestValueDate: string | null } | null
}

/** Admin dashboard notice (P3-10): unidentified deposits in suspense longer than the alert setting. */
export function UnmatchedDepositsAlert({ alert }: Props) {
  if (!alert || alert.count === 0) return null
  return (
    <div
      role='status'
      className='mb-4 flex flex-wrap items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300'
    >
      <Clock className='w-4 h-4 shrink-0 mt-0.5' />
      <span className='flex-1'>
        {alert.count} unidentified deposit{alert.count === 1 ? ' has' : 's have'} been in suspense for more than {alert.alertDays}{' '}
        days ({formatCurrency(Number(alert.totalAmount))}, oldest {alert.oldestValueDate}).
      </span>
      <Link href='/admin/reconciliation/unidentified' className='font-semibold underline'>
        Review deposits
      </Link>
    </div>
  )
}
