import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { lagosToday } from '@/lib/domain/dates'
import { getBankPostings, type BankPostingFilter } from '@/models/reconciliation/bank-postings'
import { BankPostingsClient } from '@/components/admin/reconciliation/BankPostingsClient'

export const dynamic = 'force-dynamic'

const FILTERS: BankPostingFilter[] = ['PENDING_APPROVAL', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED', 'ALL']

interface PageProps {
  searchParams: Promise<{ filter?: string }>
}

/** Bank charges and interest (P3-10B, OQ-30), RECONCILIATION_MANAGE; the owner approves. */
export default async function AdminBankPostingsPage({ searchParams }: PageProps) {
  await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
  const sp = await searchParams
  const filter = FILTERS.includes(sp.filter as BankPostingFilter) ? (sp.filter as BankPostingFilter) : 'PENDING_APPROVAL'
  const res = await getBankPostings({ status: filter })
  if (!res.success || !res.data) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load bank charges and interest: {res.error}</span>
        </div>
      </div>
    )
  }
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <BankPostingsClient
        filter={filter}
        rows={res.data.rows}
        isOwner={res.data.isOwner}
        actorId={res.data.actorId}
        reconciledThrough={res.data.reconciledThrough}
        today={lagosToday()}
      />
    </div>
  )
}
