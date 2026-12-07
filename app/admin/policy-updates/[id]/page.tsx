import { notFound } from 'next/navigation'
import { AdminPermission, NotificationChannel, NotificationStatus } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { getPolicyUpdateDraftAction } from '@/models/notifications/policy-notices'
import { PolicyUpdateDetailClient } from '@/components/admin/policy-updates/PolicyUpdateDetailClient'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Policy Update Draft | Crystal Kairos Admin',
}

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ page?: string; channel?: string; status?: string }>
}

const VALID_DELIVERY_STATUSES = new Set<string>([
  NotificationStatus.PENDING,
  NotificationStatus.SENT,
  NotificationStatus.DELIVERED,
  NotificationStatus.FAILED,
  NotificationStatus.READ,
])

/** Policy-update draft review, editing, preview, send, discard & delivery status (P4-07). */
export default async function AdminPolicyUpdateDetailPage({ params, searchParams }: PageProps) {
  const actor = await requirePermission(AdminPermission.POLICY_NOTICES_MANAGE)
  const { id } = await params
  const sp = await searchParams
  const page = sp.page ? Math.max(1, Number.parseInt(sp.page, 10) || 1) : 1
  const channel =
    sp.channel === NotificationChannel.EMAIL || sp.channel === NotificationChannel.IN_APP
      ? sp.channel
      : null
  const status =
    sp.status && VALID_DELIVERY_STATUSES.has(sp.status)
      ? (sp.status as NotificationStatus)
      : null

  const res = await getPolicyUpdateDraftAction({ id, page, channel, status })
  if (!res.success) notFound()

  const canManageNotifications = hasPermissionInSet(
    actor.role,
    actor.permissions,
    AdminPermission.NOTIFICATIONS_MANAGE,
  )

  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <PolicyUpdateDetailClient
        detail={res.data}
        channelFilter={channel}
        statusFilter={status}
        canManageNotifications={canManageNotifications}
      />
    </div>
  )
}
