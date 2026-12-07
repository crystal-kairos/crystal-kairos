import { notFound } from 'next/navigation'
import { AdminPermission, NotificationChannel } from '@/generated/prisma/enums'
import { requirePermission } from '@/lib/authz/guards'
import { getCampaignDetailAction } from '@/models/notifications/campaigns'
import { CampaignDetailClient } from '@/components/admin/notifications/CampaignDetailClient'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ page?: string; channel?: string; status?: string }>
}

/** Custom/bulk notification campaign detail & per-recipient delivery status (P4-05). */
export default async function AdminBroadcastDetailPage({ params, searchParams }: PageProps) {
  await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
  const { id } = await params
  const sp = await searchParams
  const page = sp.page ? Math.max(1, Number.parseInt(sp.page, 10) || 1) : 1
  const channel =
    sp.channel === NotificationChannel.EMAIL || sp.channel === NotificationChannel.IN_APP
      ? sp.channel
      : null
  const validStatuses = new Set(['PENDING', 'SENT', 'DELIVERED', 'FAILED', 'READ'])
  const status = sp.status && validStatuses.has(sp.status) ? sp.status : null

  const res = await getCampaignDetailAction({ id, page, channel, status })
  if (!res.success) notFound()

  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <CampaignDetailClient detail={res.data} channelFilter={channel} statusFilter={status} />
    </div>
  )
}
