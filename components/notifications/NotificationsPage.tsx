import { listInAppNotifications } from '@/features/notification/channels/in-app.channel'
import { NotificationList } from './NotificationList'

/** Server part of the notifications page; `recipientId` must come from the live session. */
export async function NotificationsPage({
  recipientId,
  basePath,
  searchParams,
}: {
  recipientId: string
  basePath: string
  searchParams: { page?: string; filter?: string }
}) {
  const page = Math.max(1, Number.parseInt(searchParams.page ?? '1', 10) || 1)
  const unreadOnly = searchParams.filter === 'unread'
  const data = await listInAppNotifications(recipientId, { page, unreadOnly })
  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize))
  return (
    <div className='flex flex-col gap-4 w-full max-w-4xl mx-auto'>
      <div>
        <h1 className='text-xl font-black text-primary'>Notifications</h1>
        <p className='text-sm text-muted-foreground'>Messages about your account and the actions waiting for you.</p>
      </div>
      <NotificationList
        items={data.items}
        unread={data.unread}
        page={data.page}
        totalPages={totalPages}
        unreadOnly={unreadOnly}
        basePath={basePath}
      />
    </div>
  )
}
