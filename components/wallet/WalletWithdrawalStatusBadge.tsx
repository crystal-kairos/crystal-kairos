import { cn } from '@/lib/utils'

const STYLES: Record<string, { label: string; className: string }> = {
  REQUESTED: { label: 'Awaiting approval', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
  APPROVED: { label: 'Approved, awaiting payment', className: 'bg-sky-500/10 text-sky-700 dark:text-sky-400' },
  PAID: { label: 'Paid', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
  REJECTED: { label: 'Rejected', className: 'bg-rose-500/10 text-rose-700 dark:text-rose-400' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground' },
  FAILED: { label: 'Transfer failed', className: 'bg-rose-500/10 text-rose-700 dark:text-rose-400' },
}

export function WalletWithdrawalStatusBadge({ status }: { status: string }) {
  const s = STYLES[status] ?? { label: status, className: 'bg-muted text-muted-foreground' }
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold', s.className)}>
      {s.label}
    </span>
  )
}
