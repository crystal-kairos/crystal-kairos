import Link from 'next/link'
import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getReconciliationDetail } from '@/models/reconciliation/query'
import { ReconciliationDetailClient } from '@/components/admin/reconciliation/ReconciliationDetailClient'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

/** One bank statement reconciliation (P3-10), RECONCILIATION_MANAGE only. */
export default async function AdminReconciliationDetailPage({ params }: PageProps) {
  await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
  const { id } = await params
  const res = await getReconciliationDetail(id)
  if (!res.success || !res.data) {
    return (
      <div className='p-6 max-w-7xl mx-auto flex flex-col gap-3'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load the reconciliation: {res.error}</span>
        </div>
        <Link href='/admin/reconciliation' className='text-sm underline'>
          Back to reconciliation
        </Link>
      </div>
    )
  }
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <ReconciliationDetailClient rec={res.data} />
    </div>
  )
}
