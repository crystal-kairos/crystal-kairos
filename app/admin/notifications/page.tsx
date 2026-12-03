import { requireStaffSession } from '@/lib/authz/guards'
import { NotificationsPage } from '@/components/notifications/NotificationsPage'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<{ page?: string; filter?: string }>
}

/** Staff in-app notifications (P4-02): only the signed-in staff member's own. */
export default async function AdminNotificationsPage({ searchParams }: PageProps) {
  const actor = await requireStaffSession()
  return <NotificationsPage recipientId={actor.id} basePath='/admin/notifications' searchParams={await searchParams} />
}
