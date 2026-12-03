import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getReconciliationsOverview } from '@/models/reconciliation/query'
import { ReconciliationOverviewClient } from '@/components/admin/reconciliation/ReconciliationOverviewClient'

export const dynamic = 'force-dynamic'

/** Bank reconciliation (P3-10), RECONCILIATION_MANAGE only. */
export default async function AdminReconciliationPage() {
  await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
  const res = await getReconciliationsOverview()
  if (!res.success || !res.data) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load reconciliations: {res.error}</span>
        </div>
      </div>
    )
  }
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <ReconciliationOverviewClient {...res.data} />
    </div>
  )
}
