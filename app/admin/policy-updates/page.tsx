import { AlertCircle } from 'lucide-react'
import { AdminPermission, PolicyUpdateStatus } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getPolicyUpdatesOverviewAction } from '@/models/notifications/policy-notices'
import { PolicyUpdatesClient } from '@/components/admin/policy-updates/PolicyUpdatesClient'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Policy Updates | Crystal Kairos Admin',
}

interface PageProps {
  searchParams: Promise<{ status?: string; page?: string }>
}

const VALID_STATUSES = new Set<string>(Object.values(PolicyUpdateStatus))

/** Policy-update drafts and member announcements (P4-07), POLICY_NOTICES_MANAGE. */
export default async function AdminPolicyUpdatesPage({ searchParams }: PageProps) {
  const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
  const sp = await searchParams
  const status =
    sp.status && VALID_STATUSES.has(sp.status) ? (sp.status as PolicyUpdateStatus) : null
  const page = sp.page ? Math.max(1, Number.parseInt(sp.page, 10) || 1) : 1

  const res = await getPolicyUpdatesOverviewAction({ status, page })
  if (!res.success) {
    return (
      <div className='p-6 max-w-7xl mx-auto'>
        <div className='bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
          <span>Failed to load policy updates: {res.error}</span>
        </div>
      </div>
    )
  }

  const canManageTemplates = hasPermissionInSet(
    actor.role,
    actor.permissions,
    AdminPermission.NOTIFICATIONS_MANAGE,
  )

  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <PolicyUpdatesClient
        overview={res.data}
        statusFilter={status}
        canManageTemplates={canManageTemplates}
      />
    </div>
  )
}
