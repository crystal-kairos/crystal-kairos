import { requireMemberSession } from '@/lib/authz/guards'
import { NotificationsPage } from '@/components/notifications/NotificationsPage'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ users: string }>
  searchParams: Promise<{ page?: string; filter?: string }>
}

/** Member in-app notifications (P4-02): only the signed-in member's own (the URL id must match). */
export default async function MemberNotificationsPage({ params, searchParams }: PageProps) {
  const actor = await requireMemberSession((await params).users)
  return (
    <NotificationsPage
      recipientId={actor.id}
      basePath={`/dashboard/${actor.id}/notifications`}
      searchParams={await searchParams}
    />
  )
}
