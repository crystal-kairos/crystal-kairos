'use client'

import { cn } from '@/lib/utils'
import { RootState } from '@/store'
import { useDispatch, useSelector } from 'react-redux'
import { Button } from '../ui/button'
import { setSidebarIsCollapsed } from '@/store/nav.store'
import {
  ChevronLeft,
  ChevronRight,
  LucideIcon,
  Settings,
  ShieldCheck,
  UserPlus,
} from 'lucide-react'
import Logo from '../common/Logo'
import { UserRole } from '@/generated/prisma/enums'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { useTranslation } from 'react-i18next'
import { useMemo } from 'react'
import UserAvatar from '../common/UserAvatar'
import { Separator } from '../ui/separator'
import Logout from '../common/logout'
import { homePathFor } from '@/lib/authz/redirects'
import { isNavItemActive } from './nav-helpers'

interface Data {
  id: string
  label: string
  href: string
  icon: LucideIcon
}

const Sidebar = ({
  role,
  data,
  showSettings = true,
  canCreateMember = false,
  homeHref,
}: {
  role: UserRole
  data: Data[]
  showSettings?: boolean
  canCreateMember?: boolean
  homeHref?: string
}) => {
  const session = useSession()
  const { t } = useTranslation('admin')
  const pathname = usePathname() ?? ''
  const { sidebarIsCollapsed } = useSelector((store: RootState) => store.nav)
  const dispatch = useDispatch()

  const values = useMemo(() => {
    const isAdmin = role !== UserRole.USER
    const dashboardLink =
      homeHref ??
      homePathFor(
        role,
        session.data?.user?.id,
      )

    return { dashboardLink, isAdmin }
  }, [role, session, homeHref])

  const profileHref = values.isAdmin
    ? '/security'
    : values.dashboardLink && values.dashboardLink !== '/'
      ? `${values.dashboardLink}/profile`
      : '/'

  const settingsHref = values.isAdmin ? '/admin/settings' : '/security'
  const settingsLabel = values.isAdmin
    ? t('layout.sidebar.menu-items.settings')
    : t('layout.sidebar.menu-items.security')
  const SettingsIcon = values.isAdmin ? Settings : ShieldCheck

  return (
    <aside
      className={cn(
        'hidden md:flex md:flex-col bg-sidebar sticky top-0 h-dvh shrink-0 z-30 dark:border-r-2',
        sidebarIsCollapsed ? 'w-20' : 'w-60',
      )}
    >
      <Button
        type='button'
        size='icon'
        aria-label={sidebarIsCollapsed ? t('expand_sidebar') : t('collapse_sidebar')}
        className='absolute right-0 translate-x-[50%] top-2 z-10 bg-sidebar-primary text-on-primary dark:bg-background dark:text-on-surface hover:bg-primary border-surface-container-low'
        onClick={() => dispatch(setSidebarIsCollapsed(!sidebarIsCollapsed))}
      >
        {sidebarIsCollapsed ? <ChevronRight /> : <ChevronLeft />}
      </Button>

      <div
        className={cn(
          'p-3 shrink-0 flex border-b-2 border-outline-variant/30',
          sidebarIsCollapsed ? 'justify-center' : 'justify-start',
        )}
      >
        <Logo showText={!sidebarIsCollapsed} href={values.dashboardLink} />
      </div>

      <div className='p-3 shrink-0 border-t border-outline-variant/15'>
        <Link
          href={profileHref}
          className='p-3 bg-sidebar-accent flex gap-2 rounded-md overflow-hidden'
          title={session.data?.user?.name ?? ''}
        >
          <UserAvatar />
          <div
            className={cn(
              'text-sidebar-foreground min-w-0 flex-1',
              sidebarIsCollapsed ? 'hidden' : 'block',
            )}
          >
            <h3 className='truncate'>
              {values.isAdmin ? 'System Admin' : session.data?.user.name}
            </h3>
            <p className='text-xs overflow-hidden text-ellipsis whitespace-nowrap'>
              {values.isAdmin
                ? session.data?.user.name
                : session.data?.user.email}
            </p>
          </div>
        </Link>
      </div>

      <nav
        aria-label={t('sidebar_navigation')}
        className='p-3 flex flex-col gap-1 flex-1 min-h-0 overflow-y-auto'
      >
        {data.map((item) => {
          const isActive = isNavItemActive(
            pathname,
            values.dashboardLink,
            item.href,
          )
          const itemHref = item.href
            ? `${values.dashboardLink}${item.href}`
            : values.dashboardLink

          return (
            <Link
              href={itemHref}
              key={item.id}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'flex gap-2 items-center p-3 shrink-0 text-sidebar-foreground rounded-md hover:bg-sidebar-accent',
                isActive ? 'bg-secondary' : '',
                sidebarIsCollapsed ? 'justify-center' : 'justify-start',
              )}
              title={t(item.label)}
            >
              <item.icon className='shrink-0' />
              <span
                className={cn(
                  'truncate',
                  sidebarIsCollapsed ? 'hidden' : 'block',
                )}
              >
                {t(item.label)}
              </span>
            </Link>
          )
        })}
      </nav>

      <div className='shrink-0'>
        {values.isAdmin && canCreateMember && (
          <div className='p-3'>
            <Button
              asChild
              variant='secondary'
              className={cn(
                'w-full rounded-sm text-on-secondary',
                sidebarIsCollapsed ? 'justify-center px-0' : 'justify-start',
              )}
              title={t('layout.mobile-bottom-bar.add.add-member')}
            >
              <Link href='/admin/members/new'>
                <UserPlus className='shrink-0' />
                <span className={cn(sidebarIsCollapsed ? 'hidden' : 'block')}>
                  {t('layout.mobile-bottom-bar.add.add-member')}
                </span>
              </Link>
            </Button>
          </div>
        )}

        <Separator className='bg-tertiary' />

        <div className='p-3 flex flex-col gap-2'>
          {showSettings && (
            <Button
              asChild
              variant='ghost'
              className={cn(
                'w-full py-2 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground rounded-md',
                sidebarIsCollapsed ? 'justify-center' : 'justify-start',
              )}
              title={settingsLabel}
            >
              <Link href={settingsHref}>
                <SettingsIcon className='shrink-0' />
                <span className={cn(sidebarIsCollapsed ? 'hidden' : 'block')}>
                  {settingsLabel}
                </span>
              </Link>
            </Button>
          )}
          <Logout showText={!sidebarIsCollapsed} />
        </div>
      </div>
    </aside>
  )
}

export default Sidebar
