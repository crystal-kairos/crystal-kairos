import Link from 'next/link'
import { AlertCircle } from 'lucide-react'
import { RecoveryCaseStatus } from '@/generated/prisma/enums'
import { listRecoveryCasesQuery } from '@/models/recovery/query'
import { RecoveryQueueTable } from '@/components/admin/RecoveryCaseClient'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'

export const metadata = { title: 'Recovery cases | Admin Dashboard' }

const FILTERS: Array<{ value: string; label: string }> = [
  { value: 'OPEN', label: 'All open' },
  { value: RecoveryCaseStatus.ELIGIBLE, label: 'Eligible' },
  { value: RecoveryCaseStatus.NOTICE_ISSUED, label: 'Notice issued' },
  { value: RecoveryCaseStatus.READY_FOR_EXECUTION, label: 'Ready for execution' },
  { value: RecoveryCaseStatus.EXECUTED, label: 'Partly recovered' },
  { value: RecoveryCaseStatus.ON_HOLD, label: 'On hold' },
  { value: 'CLOSED', label: 'Closed' },
]

interface PageProps {
  searchParams: Promise<{ status?: string }>
}

export default async function AdminRecoveryPage({ searchParams }: PageProps) {
  const { status: raw } = await searchParams
  const status = FILTERS.some((f) => f.value === raw) ? (raw as RecoveryCaseStatus | 'OPEN' | 'CLOSED') : 'OPEN'
  const res = await listRecoveryCasesQuery({ status })

  if (!res.success) {
    return (
      <div className="bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs">
        <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
        <span>Failed to load recovery cases: {res.error}</span>
      </div>
    )
  }

  const counts = res.data.counts
  const countFor = (value: string) =>
    value === 'OPEN'
      ? (counts.ELIGIBLE ?? 0) + (counts.NOTICE_ISSUED ?? 0) + (counts.READY_FOR_EXECUTION ?? 0) + (counts.EXECUTED ?? 0) + (counts.ON_HOLD ?? 0)
      : value === 'CLOSED'
        ? (counts.CLOSED_PAID ?? 0) + (counts.CLOSED_WAIVED ?? 0) + (counts.CLOSED_WRITTEN_OFF ?? 0)
        : (counts[value as RecoveryCaseStatus] ?? 0)

  return (
    <div className="container mx-auto py-6 space-y-5">
      <div>
        <h1 className="text-xl font-bold text-primary">Recovery cases</h1>
        <p className="text-sm text-muted-foreground max-w-2xl">
          Overdue loan instalments and e-ajo contributions become cases on day 15. Nothing is recovered
          automatically: a final notice is issued first, and execution needs a separate approval.
        </p>
      </div>
      <HorizontalScrollStrip as="nav" activeKey={status} label="Filter by status" contentClassName="gap-2 pb-1">
        {FILTERS.map((f) => (
          <Link
            key={f.value}
            href={`/admin/recovery?status=${f.value}`}
            aria-current={f.value === status ? 'page' : undefined}
            className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border ${
              f.value === status ? 'bg-primary text-white border-primary' : 'border-border text-muted-foreground hover:bg-muted'
            }`}
          >
            {f.label} ({countFor(f.value)})
          </Link>
        ))}
      </HorizontalScrollStrip>
      <RecoveryQueueTable rows={res.data.rows} />
    </div>
  )
}
