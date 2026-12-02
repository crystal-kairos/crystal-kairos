import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getWalletWithdrawalQueue, type WalletWithdrawalQueueFilter } from '@/models/wallet/query'
import { WalletWithdrawalsQueueClient } from '@/components/admin/WalletWithdrawalsQueueClient'

export const dynamic = 'force-dynamic'

const FILTERS: WalletWithdrawalQueueFilter[] = ['open', 'requested', 'approved', 'paid', 'closed', 'all']

interface PageProps {
  searchParams: Promise<{ filter?: string; page?: string }>
}

/** Wallet withdrawal queue (P3-08), WALLET_WITHDRAWALS_REVIEW only. */
export default async function AdminWalletWithdrawalsPage({ searchParams }: PageProps) {
  await requirePermission(AdminPermission.WALLET_WITHDRAWALS_REVIEW)
  const sp = await searchParams
  const filter = FILTERS.includes(sp.filter as WalletWithdrawalQueueFilter)
    ? (sp.filter as WalletWithdrawalQueueFilter)
    : 'open'
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1)

  const res = await getWalletWithdrawalQueue(filter, page)
  if (!res.success || !res.data) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load wallet withdrawals: {res.error}</span>
        </div>
      </div>
    )
  }

  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <WalletWithdrawalsQueueClient
        actorId={res.data.actorId}
        filter={res.data.filter}
        ageingAlertHours={res.data.ageingAlertHours}
        ageingCount={res.data.ageingCount}
        page={res.data.page}
        pageSize={res.data.pageSize}
        total={res.data.total}
        rows={res.data.rows}
      />
    </div>
  )
}
