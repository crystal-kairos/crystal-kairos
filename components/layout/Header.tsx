import AvatarMenu from '../common/AvatarMenu'
import ThemeToggle from '../common/ThemeToggle'
import NotificationBell from '../notifications/NotificationBell'
import { LiveRefreshController } from './LiveRefreshController'

interface HeaderProps {
  /** In-app notifications page for the signed-in user (P4-02). */
  notificationsHref?: string
  unreadCount?: number
  /** Authenticated dashboard scope that enables near-live visibility-aware polling (P4-06). */
  refreshScope?: 'admin' | 'member'
}

const Header = ({ notificationsHref, unreadCount = 0, refreshScope }: HeaderProps) => {
  return (
    <div className='border-b border-outline-variant'>
      <div className='w-[90%] mx-auto py-2 flex justify-end'>
        <div className='flex gap-3 items-center'>
          <ThemeToggle />
          {refreshScope ? (
            <LiveRefreshController
              notificationsHref={notificationsHref}
              unreadCount={unreadCount}
              scope={refreshScope}
            />
          ) : notificationsHref ? (
            <NotificationBell href={notificationsHref} unreadCount={unreadCount} />
          ) : null}
          <AvatarMenu />
        </div>
      </div>
    </div>
  )
}

export default Header
