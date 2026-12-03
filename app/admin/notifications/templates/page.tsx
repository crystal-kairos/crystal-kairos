import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getTemplatesOverviewAction } from '@/models/notifications/templates'
import { listAssignableEvents } from '@/features/notification/templates/variables'
import { EmailTemplatesClient } from '@/components/admin/notifications/EmailTemplatesClient'

export const dynamic = 'force-dynamic'

/** Email templates (P4-03), NOTIFICATIONS_MANAGE. */
export default async function EmailTemplatesPage() {
  await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
  const res = await getTemplatesOverviewAction()
  if (!res.success) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load email templates: {res.error}</span>
        </div>
      </div>
    )
  }
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <EmailTemplatesClient overview={res.data} assignableEvents={listAssignableEvents()} />
    </div>
  )
}
