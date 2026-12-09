import Link from 'next/link'
import { AlertCircle } from 'lucide-react'
import { listSettlementCasesQuery, type SettlementListFilter } from '@/models/settlements/query'
import { OpenSettlementCaseForm, SettlementQueueTable } from '@/components/admin/SettlementCaseClient'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'

export const metadata = { title: 'Settlements | Admin Dashboard' }

const FILTERS: Array<{ value: SettlementListFilter; label: string }> = [
  { value: 'OPEN', label: 'Open' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'ALL', label: 'All' },
]

interface PageProps {
  searchParams: Promise<{ status?: string }>
}

export default async function AdminSettlementsPage({ searchParams }: PageProps) {
  const { status: raw } = await searchParams
  const filter = FILTERS.find((f) => f.value === raw)?.value ?? 'OPEN'
  const res = await listSettlementCasesQuery({ filter })

  if (!res.success) {
    return (
      <div className="bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs">
        <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
        <span>Failed to load settlement cases: {res.error}</span>
      </div>
    )
  }

  const counts = res.data.counts
  const countFor = (value: SettlementListFilter) => {
    const all = Object.values(counts).reduce((s, n) => s + (n ?? 0), 0)
    if (value === 'ALL') return all
    if (value === 'OPEN') return all - (counts.CLOSED ?? 0) - (counts.CANCELLED ?? 0)
    return counts[value] ?? 0
  }

  return (
    <div className="container mx-auto py-6 space-y-5">
      <div>
        <h1 className="text-xl font-bold text-primary">Member settlements</h1>
        <p className="text-sm text-muted-foreground max-w-2xl">
          Settles a member&apos;s account after death or exit: savings, wallet and e-ajo contributions pay what the
          member owes, and the owner approves the net amount before it is paid to verified payees.
        </p>
      </div>
      <OpenSettlementCaseForm />
      <HorizontalScrollStrip as="nav" activeKey={filter} label="Filter by status" contentClassName="gap-2 pb-1">
        {FILTERS.map((f) => (
          <Link
            key={f.value}
            href={`/admin/settlements?status=${f.value}`}
            aria-current={f.value === filter ? 'page' : undefined}
            className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border ${
              f.value === filter ? 'bg-primary text-white border-primary' : 'border-border text-muted-foreground hover:bg-muted'
            }`}
          >
            {f.label} ({countFor(f.value)})
          </Link>
        ))}
      </HorizontalScrollStrip>
      <SettlementQueueTable rows={res.data.rows} />
    </div>
  )
}
