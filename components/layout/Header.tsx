import AvatarMenu from '../common/AvatarMenu'
import Logo from '../common/Logo'
import ThemeToggle from '../common/ThemeToggle'
import NotificationBell from '../notifications/NotificationBell'
import { LiveRefreshController } from './LiveRefreshController'

interface HeaderProps {
  /** Home route for the signed-in user (dashboard or /admin). */
  homeHref?: string
  /** In-app notifications page for the signed-in user (P4-02). */
  notificationsHref?: string
  unreadCount?: number
  /** Authenticated dashboard scope that enables near-live visibility-aware polling (P4-06). */
  refreshScope?: 'admin' | 'member'
}

const Header = ({
  homeHref = '/',
  notificationsHref,
  unreadCount = 0,
  refreshScope,
}: HeaderProps) => {
  return (
    <header className='border-b border-outline-variant/40 bg-background'>
      <div className='px-4 md:px-6 py-2 flex items-center justify-between md:justify-end gap-2'>
        <div className='md:hidden flex items-center min-w-0'>
          <Logo
            size='compact'
            href={homeHref}
            textClassName='text-primary dark:text-foreground truncate'
          />
        </div>
        <div className='flex gap-2 sm:gap-3 items-center shrink-0'>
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
    </header>
  )
}

export default Header
