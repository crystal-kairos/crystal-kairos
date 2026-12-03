import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getUnidentifiedDepositsPage, type DepositFilter } from '@/models/reconciliation/query'
import { UnidentifiedDepositsClient } from '@/components/admin/reconciliation/UnidentifiedDepositsClient'

export const dynamic = 'force-dynamic'

const FILTERS: DepositFilter[] = ['UNMATCHED', 'ASSIGNED', 'MATCHED', 'REFUNDED', 'ALL']

interface PageProps {
  searchParams: Promise<{ filter?: string; page?: string }>
}

/** Unidentified deposits in suspense (P3-10), RECONCILIATION_MANAGE only. */
export default async function AdminUnidentifiedDepositsPage({ searchParams }: PageProps) {
  await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
  const sp = await searchParams
  const filter = FILTERS.includes(sp.filter as DepositFilter) ? (sp.filter as DepositFilter) : 'UNMATCHED'
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1)

  const res = await getUnidentifiedDepositsPage(filter, page)
  if (!res.success || !res.data) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load unidentified deposits: {res.error}</span>
        </div>
      </div>
    )
  }
  const { filter: f, page: p, pageSize, total, rows, suspenseBalance, ageing, today } = res.data
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <UnidentifiedDepositsClient
        filter={f}
        page={p}
        pageSize={pageSize}
        total={total}
        rows={rows}
        suspenseBalance={suspenseBalance}
        ageing={ageing}
        today={today}
      />
    </div>
  )
}
