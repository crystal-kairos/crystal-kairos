import { AlertCircle } from 'lucide-react'
import { AdminPermission } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { getBroadcastsOverviewAction } from '@/models/notifications/campaigns'
import { BroadcastsClient } from '@/components/admin/notifications/BroadcastsClient'

export const dynamic = 'force-dynamic'

/** Controlled custom and bulk notifications (P4-05), NOTIFICATIONS_MANAGE. */
export default async function AdminBroadcastsPage() {
  await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
  const res = await getBroadcastsOverviewAction()
  if (!res.success) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load custom notifications: {res.error}</span>
        </div>
      </div>
    )
  }

  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <BroadcastsClient overview={res.data} />
    </div>
  )
}
