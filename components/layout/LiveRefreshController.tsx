'use client'

import { useCallback, useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import { RefreshCw, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import NotificationBell from '@/components/notifications/NotificationBell'
import { getRefreshPolicy } from '@/features/realtime/refresh-policy'
import { useRefreshWhenVisible } from '@/hooks/useRefreshWhenVisible'
import { getMyUnreadNotificationCountAction } from '@/models/notifications/actions'

interface LiveRefreshControllerProps {
  /** Authenticated notifications link; renders the header bell when provided. */
  notificationsHref?: string
  /** Server-rendered unread notification count from the authenticated layout. */
  unreadCount: number
  /** Authenticated dashboard area that mounted this controller. */
  scope: 'admin' | 'member'
}

/**
 * Coordinates near-live polling inside authenticated dashboard layouts (P4-06).
 *
 * - On live operational views (`policy.mode === 'page'`), refreshes Server Components via
 *   `router.refresh()` while the tab is visible and displays a subtle near-live status control.
 * - On form, editor, settings and heavy-list views (`policy.mode === 'badge-only'`), skips
 *   `router.refresh()` completely and polls only the lightweight unread notification count.
 * - Never polls on unauthenticated or mismatched-scope routes.
 */
export function LiveRefreshController({
  notificationsHref,
  unreadCount,
  scope,
}: LiveRefreshControllerProps) {
  const pathname = usePathname() ?? ''
  const policy = useMemo(() => getRefreshPolicy(pathname), [pathname])
  const scopeMatches = policy.scope === scope

  const [badgeCount, setBadgeCount] = useState(unreadCount)
  const [syncedUnread, setSyncedUnread] = useState(unreadCount)
  if (syncedUnread !== unreadCount) {
    setSyncedUnread(unreadCount)
    setBadgeCount(unreadCount)
  }

  const pollUnreadBadge = useCallback(async () => {
    const res = await getMyUnreadNotificationCountAction()
    if (res.success && res.data) {
      setBadgeCount(res.data.unreadCount)
    }
  }, [])

  const isPageMode = scopeMatches && policy.mode === 'page'
  const isBadgeOnlyMode = scopeMatches && policy.mode === 'badge-only' && Boolean(notificationsHref)

  const refreshState = useRefreshWhenVisible({
    policy,
    enabled: isPageMode || isBadgeOnlyMode,
    onRefresh: isBadgeOnlyMode ? pollUnreadBadge : undefined,
    pauseWhenDialogOpen: isPageMode,
  })

  const statusText = refreshState.isOffline
    ? 'Offline'
    : refreshState.isIdlePaused
      ? 'Paused'
      : 'Near-live'

  const statusTitle = refreshState.isOffline
    ? 'You appear to be offline. Automatic updates will resume when reconnected.'
    : refreshState.isIdlePaused
      ? 'Automatic updates paused after inactivity. Click to refresh and resume.'
      : `${policy.label} (updates automatically without reload, not instantaneous). Click to refresh now.`

  return (
    <div className='flex items-center gap-2'>
      {isPageMode ? (
        <Button
          type='button'
          size='sm'
          variant='ghost'
          onClick={refreshState.refreshNow}
          disabled={refreshState.isOffline || refreshState.isRefreshing}
          title={statusTitle}
          aria-label={statusTitle}
          className='h-8 px-2 text-xs text-muted-foreground hover:text-primary gap-1.5'
        >
          {refreshState.isOffline ? (
            <WifiOff className='w-3.5 h-3.5 text-amber-600' aria-hidden='true' />
          ) : (
            <span
              aria-hidden='true'
              className={`w-1.5 h-1.5 rounded-full ${
                refreshState.isIdlePaused ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
            />
          )}
          <span className='hidden sm:inline'>{statusText}</span>
          <RefreshCw
            className={`w-3.5 h-3.5 ${refreshState.isRefreshing ? 'animate-spin' : ''}`}
            aria-hidden='true'
          />
        </Button>
      ) : null}
      {notificationsHref ? (
        <NotificationBell href={notificationsHref} unreadCount={badgeCount} />
      ) : null}
    </div>
  )
}
