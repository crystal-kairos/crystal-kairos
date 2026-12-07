'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { CheckCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { markAllNotificationsReadAction, markNotificationReadAction } from '@/models/notifications/actions'
import type { InAppNotificationItem } from '@/features/notification/channels/in-app.channel'

interface NotificationListProps {
  items: InAppNotificationItem[]
  unread: number
  page: number
  totalPages: number
  unreadOnly: boolean
  /** Base path of this page, e.g. /admin/notifications or /dashboard/<id>/notifications. */
  basePath: string
}

const dateFormat = new Intl.DateTimeFormat('en-NG', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lagos',
})

function pageHref(basePath: string, page: number, unreadOnly: boolean) {
  const params = new URLSearchParams()
  if (page > 1) params.set('page', String(page))
  if (unreadOnly) params.set('filter', 'unread')
  const qs = params.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

/** In-app notification list with optimistic mark-as-read and error rollback (P4-02, P4-06). */
export function NotificationList({ items, unread, page, totalPages, unreadOnly, basePath }: NotificationListProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [readIds, setReadIds] = useState<Set<string>>(new Set())
  const [allReadOptimistic, setAllReadOptimistic] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [syncedItems, setSyncedItems] = useState(items)
  const [markAllInFlight, setMarkAllInFlight] = useState(false)

  if (syncedItems !== items) {
    setSyncedItems(items)
    const serverRead = new Set(items.filter((i) => Boolean(i.readAt)).map((i) => i.id))
    setReadIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<string>()
      for (const id of prev) {
        if (!serverRead.has(id)) next.add(id)
      }
      return next
    })
    // The server snapshot is the truth once "mark all" has finished: later notifications that
    // arrive through live refresh must show as unread again.
    if (!markAllInFlight) {
      setAllReadOptimistic(false)
    }
  }

  const isRead = (n: InAppNotificationItem) => Boolean(n.readAt) || allReadOptimistic || readIds.has(n.id)

  const optimisticMarkedOnPage = items.filter((i) => !i.readAt && readIds.has(i.id)).length
  const displayedUnread = allReadOptimistic ? 0 : Math.max(0, unread - optimisticMarkedOnPage)

  const markRead = (id: string, then?: () => void) => {
    const alreadyOptimistic = readIds.has(id)
    setActionError(null)
    if (!alreadyOptimistic) {
      setReadIds((prev) => {
        const next = new Set(prev)
        next.add(id)
        return next
      })
    }

    startTransition(async () => {
      try {
        const res = await markNotificationReadAction(id)
        if (!res.success) {
          const message = res.error ?? 'Failed to update the notification.'
          if (!alreadyOptimistic) {
            setReadIds((prev) => {
              const next = new Set(prev)
              next.delete(id)
              return next
            })
          }
          setActionError(message)
          toast.error(message)
          return
        }
        if (then) then()
        else router.refresh()
      } catch {
        const message = 'Failed to update the notification.'
        if (!alreadyOptimistic) {
          setReadIds((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        }
        setActionError(message)
        toast.error(message)
      }
    })
  }

  const markAll = () => {
    const prevAllRead = allReadOptimistic
    setActionError(null)
    setAllReadOptimistic(true)
    setMarkAllInFlight(true)

    startTransition(async () => {
      try {
        const res = await markAllNotificationsReadAction()
        if (!res.success) {
          const message = res.error ?? 'Failed to update notifications.'
          setAllReadOptimistic(prevAllRead)
          setActionError(message)
          toast.error(message)
          return
        }
        router.refresh()
      } catch {
        const message = 'Failed to update notifications.'
        setAllReadOptimistic(prevAllRead)
        setActionError(message)
        toast.error(message)
      } finally {
        setMarkAllInFlight(false)
      }
    })
  }

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex gap-2 text-sm'>
          <Button asChild size='sm' variant={unreadOnly ? 'outline' : 'default'}>
            <Link href={pageHref(basePath, 1, false)}>All</Link>
          </Button>
          <Button asChild size='sm' variant={unreadOnly ? 'default' : 'outline'}>
            <Link href={pageHref(basePath, 1, true)}>Unread ({displayedUnread})</Link>
          </Button>
        </div>
        <Button size='sm' variant='outline' onClick={markAll} disabled={pending || displayedUnread === 0}>
          <CheckCheck className='w-4 h-4' /> Mark all as read
        </Button>
      </div>

      {actionError ? (
        <p role='alert' className='text-xs text-error bg-error-container/10 border border-error-container/30 rounded-md px-3 py-2'>
          {actionError}
        </p>
      ) : null}

      {items.length === 0 ? (
        <p className='text-sm text-muted-foreground py-10 text-center'>
          {unreadOnly ? 'You have no unread notifications.' : 'You have no notifications yet.'}
        </p>
      ) : (
        <ul className='flex flex-col divide-y divide-outline-variant border border-outline-variant rounded-lg'>
          {items.map((n) => {
            const read = isRead(n)
            return (
              <li key={n.id} className={`p-4 flex flex-col gap-1 ${read ? '' : 'bg-primary/5'}`}>
                <div className='flex flex-wrap items-center gap-2'>
                  {!read ? <span className='w-2 h-2 rounded-full bg-primary' aria-label='Unread' /> : null}
                  <Badge variant='outline'>{n.label}</Badge>
                  <span className='font-semibold text-sm'>{n.title}</span>
                  <span className='text-xs text-muted-foreground ml-auto'>
                    {dateFormat.format(new Date(n.createdAt))}
                  </span>
                </div>
                <p className='text-sm text-muted-foreground whitespace-pre-line'>{n.message}</p>
                <div className='flex gap-2 mt-1'>
                  {n.linkPath ? (
                    <Button
                      size='sm'
                      variant='link'
                      className='px-0'
                      disabled={pending}
                      onClick={() => {
                        const target = n.linkPath as string
                        if (read) router.push(target)
                        else markRead(n.id, () => router.push(target))
                      }}
                    >
                      Open
                    </Button>
                  ) : null}
                  {!read ? (
                    <Button size='sm' variant='link' className='px-0' disabled={pending} onClick={() => markRead(n.id)}>
                      Mark as read
                    </Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {totalPages > 1 ? (
        <div className='flex items-center justify-between text-sm'>
          {page > 1 ? (
            <Link className='underline' href={pageHref(basePath, page - 1, unreadOnly)}>
              Newer
            </Link>
          ) : (
            <span />
          )}
          <span className='text-muted-foreground'>
            Page {page} of {totalPages}
          </span>
          {page < totalPages ? (
            <Link className='underline' href={pageHref(basePath, page + 1, unreadOnly)}>
              Older
            </Link>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </div>
  )
}
