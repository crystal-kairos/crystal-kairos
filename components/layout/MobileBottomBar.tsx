'use client'

import { useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { useTranslation } from 'react-i18next'
import {
  ArrowDownToLine,
  Banknote,
  Bell,
  Handshake,
  Home,
  Landmark,
  Lock,
  type LucideIcon,
  MoreHorizontal,
  Settings,
  ShieldCheck,
  User,
  UserPlus,
  Wallet,
} from 'lucide-react'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import {
  canAccessAdminNavSection,
  hasPermissionInSet,
} from '@/lib/authz/permissions'
import { homePathFor } from '@/lib/authz/redirects'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog'
import { Separator } from '../ui/separator'
import Logout from '../common/logout'
import { adminNavItems } from './data'
import { isNavItemActive, splitAdminMobileNav } from './nav-helpers'

interface MobileBottomBarProps {
  role?: UserRole
  permissions?: readonly AdminPermission[]
  homeHref?: string
}

interface BarItem {
  id: string
  label: string
  href: string
  icon: LucideIcon
  /** Absolute route match target when href does not sit under dashboardLink (e.g. /security). */
  absolute?: boolean
}

const MobileBottomBar = ({
  role,
  permissions = [],
  homeHref,
}: MobileBottomBarProps) => {
  const pathname = usePathname() ?? ''
  const { t } = useTranslation('admin')
  const session = useSession()
  const [moreOpen, setMoreOpen] = useState(false)

  const nav = useMemo(() => {
    const effectiveRole =
      role ?? (session.data?.user?.role as UserRole | undefined)
    const isAdmin =
      effectiveRole === UserRole.ADMIN || effectiveRole === UserRole.OWNER
    const dashboardLink =
      homeHref ?? homePathFor(effectiveRole, session.data?.user?.id)

    if (isAdmin) {
      const permittedAdmin = adminNavItems.filter((item) =>
        canAccessAdminNavSection(effectiveRole, permissions, item.id),
      )
      const { primaryItems, moreItems } = splitAdminMobileNav(permittedAdmin)
      const canCreateMember = hasPermissionInSet(
        effectiveRole,
        permissions,
        AdminPermission.MEMBERS_CREATE,
      )
      const canAccessSettings = canAccessAdminNavSection(
        effectiveRole,
        permissions,
        'settings',
      )

      return {
        isAdmin: true as const,
        dashboardLink,
        canCreateMember,
        canAccessSettings,
        primaryItems: primaryItems.map((item) => ({
          id: item.id,
          label: t(item.label),
          href: item.href,
          icon: item.icon,
        })),
        moreItems: moreItems.map((item) => ({
          id: item.id,
          label: t(item.label),
          href: item.href,
          icon: item.icon,
        })),
      }
    }

    const memberPrimary: BarItem[] = [
      {
        id: 'dashboard',
        label: t('layout.sidebar.menu-items.home'),
        href: '',
        icon: Home,
      },
      {
        id: 'savings',
        label: t('layout.sidebar.menu-items.savings'),
        href: '/savings',
        icon: Wallet,
      },
      {
        id: 'loans',
        label: t('layout.sidebar.menu-items.loans'),
        href: '/loans',
        icon: Banknote,
      },
      {
        id: 'eajo',
        label: t('layout.sidebar.menu-items.eajo_short'),
        href: '/eajo',
        icon: Handshake,
      },
    ]

    const memberMore: BarItem[] = [
      {
        id: 'wallet',
        label: t('layout.sidebar.menu-items.wallet'),
        href: '/wallet',
        icon: ArrowDownToLine,
      },
      {
        id: 'guarantees',
        label: t('layout.sidebar.menu-items.guarantees'),
        href: '/guarantees',
        icon: ShieldCheck,
      },
      {
        id: 'notifications',
        label: t('layout.sidebar.menu-items.notifications'),
        href: '/notifications',
        icon: Bell,
      },
      {
        id: 'profile',
        label: t('layout.sidebar.menu-items.profile'),
        href: '/profile',
        icon: User,
      },
      {
        id: 'banks',
        label: t('layout.sidebar.menu-items.bank_accounts'),
        href: '/banks',
        icon: Landmark,
      },
      {
        id: 'security',
        label: t('layout.sidebar.menu-items.security'),
        href: '/security',
        icon: Lock,
        absolute: true,
      },
    ]

    return {
      isAdmin: false as const,
      dashboardLink,
      canCreateMember: false,
      canAccessSettings: false,
      primaryItems: memberPrimary,
      moreItems: memberMore,
    }
  }, [role, permissions, homeHref, session.data?.user?.id, session.data?.user?.role, t])

  const resolveHref = (item: BarItem) => {
    if (item.absolute) return item.href
    return item.href ? `${nav.dashboardLink}${item.href}` : nav.dashboardLink
  }

  const checkActive = (item: BarItem) => {
    if (item.absolute) {
      return pathname === item.href || pathname.startsWith(`${item.href}/`)
    }
    return isNavItemActive(pathname, nav.dashboardLink, item.href)
  }

  const isMoreActive =
    nav.moreItems.some((item) => checkActive(item)) ||
    (nav.isAdmin &&
      (pathname.startsWith('/admin/settings') ||
        pathname.startsWith('/security')))

  return (
    <>
      <nav
        aria-label={t('mobile_navigation')}
        className='md:hidden bg-sidebar fixed inset-x-0 bottom-0 z-40 border-t border-sidebar-border pb-[env(safe-area-inset-bottom)]'
      >
        <div className='flex items-stretch'>
          {nav.primaryItems.map((item) => {
            const isActive = checkActive(item)
            const href = resolveHref(item)

            return (
              <Link
                href={href}
                key={item.id}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-2 px-1 text-sidebar-foreground hover:bg-sidebar-accent transition-colors',
                  isActive && 'bg-secondary text-on-secondary',
                )}
              >
                <item.icon className='w-5 h-5 shrink-0' aria-hidden='true' />
                <span className='text-[11px] font-medium leading-tight whitespace-nowrap truncate max-w-full'>
                  {item.label}
                </span>
              </Link>
            )
          })}

          <button
            type='button'
            onClick={() => setMoreOpen(true)}
            aria-haspopup='dialog'
            aria-expanded={moreOpen}
            className={cn(
              'flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-2 px-1 text-sidebar-foreground hover:bg-sidebar-accent transition-colors cursor-pointer',
              (moreOpen || isMoreActive) && 'bg-secondary text-on-secondary',
            )}
          >
            <MoreHorizontal className='w-5 h-5 shrink-0' aria-hidden='true' />
            <span className='text-[11px] font-medium leading-tight whitespace-nowrap truncate max-w-full'>
              {t('layout.sidebar.menu-items.more')}
            </span>
          </button>
        </div>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent className='top-auto bottom-0 left-0 right-0 translate-x-0 translate-y-0 max-w-none sm:max-w-none rounded-t-2xl rounded-b-none p-0 gap-0 max-h-[82dvh] flex flex-col overflow-hidden'>
          <DialogHeader className='px-5 pt-5 pb-3 border-b border-outline-variant/20 text-left shrink-0'>
            <DialogTitle>{t('layout.sidebar.menu-items.more')}</DialogTitle>
            <DialogDescription className='sr-only'>
              Additional navigation sections and account actions
            </DialogDescription>
          </DialogHeader>

          <div className='flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-1'>
            {nav.isAdmin && nav.canCreateMember && (
              <Link
                href='/admin/members/new'
                onClick={() => setMoreOpen(false)}
                className='flex items-center gap-3 px-3 py-2.5 rounded-lg bg-secondary/10 text-secondary font-medium hover:bg-secondary/20 transition-colors mb-1'
              >
                <UserPlus className='w-5 h-5 shrink-0' aria-hidden='true' />
                <span>{t('layout.mobile-bottom-bar.add.add-member')}</span>
              </Link>
            )}

            {nav.moreItems.map((item) => {
              const isActive = checkActive(item)
              const href = resolveHref(item)

              return (
                <Link
                  key={item.id}
                  href={href}
                  onClick={() => setMoreOpen(false)}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 px-3 py-2.5 rounded-lg text-foreground hover:bg-surface-container-low transition-colors',
                    isActive && 'bg-primary/10 text-primary font-semibold',
                  )}
                >
                  <item.icon className='w-5 h-5 shrink-0' aria-hidden='true' />
                  <span className='truncate'>{item.label}</span>
                </Link>
              )
            })}

            {nav.isAdmin && (
              <>
                <Separator className='my-2' />
                {nav.canAccessSettings && (
                  <Link
                    href='/admin/settings'
                    onClick={() => setMoreOpen(false)}
                    aria-current={
                      pathname.startsWith('/admin/settings') ? 'page' : undefined
                    }
                    className={cn(
                      'flex items-center gap-3 px-3 py-2.5 rounded-lg text-foreground hover:bg-surface-container-low transition-colors',
                      pathname.startsWith('/admin/settings') &&
                        'bg-primary/10 text-primary font-semibold',
                    )}
                  >
                    <Settings className='w-5 h-5 shrink-0' aria-hidden='true' />
                    <span>{t('layout.sidebar.menu-items.settings')}</span>
                  </Link>
                )}
                <Link
                  href='/security'
                  onClick={() => setMoreOpen(false)}
                  aria-current={
                    pathname.startsWith('/security') ? 'page' : undefined
                  }
                  className={cn(
                    'flex items-center gap-3 px-3 py-2.5 rounded-lg text-foreground hover:bg-surface-container-low transition-colors',
                    pathname.startsWith('/security') &&
                      'bg-primary/10 text-primary font-semibold',
                  )}
                >
                  <Lock className='w-5 h-5 shrink-0' aria-hidden='true' />
                  <span>{t('layout.sidebar.menu-items.security')}</span>
                </Link>
              </>
            )}
          </div>

          <div className='shrink-0 border-t border-outline-variant/20 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] bg-background'>
            <Logout />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

export default MobileBottomBar
