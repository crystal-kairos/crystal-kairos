import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Provider } from 'react-redux'
import { configureStore } from '@reduxjs/toolkit'
import navReducer from '@/store/nav.store'
import adminLocale from '@/locales/en/admin.json'
import commonLocale from '@/locales/en/common.json'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import { ALL_ADMIN_PERMISSIONS } from '@/lib/authz/permissions'

let mockPathname = '/admin'
let mockSession: {
  data: {
    user: { id: string; role: string; name?: string; email?: string }
  } | null
  status: 'authenticated' | 'unauthenticated' | 'loading'
} = {
  data: null,
  status: 'unauthenticated',
}

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}))

vi.mock('next-auth/react', () => ({
  useSession: () => mockSession,
  signOut: vi.fn(),
}))

function lookupTranslation(ns: string | undefined, key: string): string {
  const source = ns === 'common' ? commonLocale : adminLocale
  const parts = key.split('.')
  let cur: unknown = source
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in cur) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return key
    }
  }
  return typeof cur === 'string' ? cur : key
}

vi.mock('react-i18next', () => ({
  useTranslation: (ns?: string) => ({
    t: (key: string) => lookupTranslation(ns, key),
  }),
}))

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; priority?: boolean }) => {
    const rest = { ...props }
    delete rest.fill
    delete rest.priority
    // eslint-disable-next-line @next/next/no-img-element
    return <img alt={rest.alt ?? ''} {...rest} />
  },
}))

import { isNavItemActive, splitAdminMobileNav } from '@/components/layout/nav-helpers'
import { adminNavItems, userNavItems } from '@/components/layout/data'
import LandingPage from '@/components/home/LandingPage'
import MobileBottomBar from '@/components/layout/MobileBottomBar'
import Sidebar from '@/components/layout/Sidebar'
import AddPopUp from '@/components/layout/AddPopUp'
import { UnauthorizedActions } from '@/components/auth/UnauthorizedActions'
import ErrorBoundary from '@/app/error'

function makeTestStore() {
  return configureStore({
    reducer: { nav: navReducer },
  })
}

function renderWithStore(ui: React.ReactElement) {
  return render(<Provider store={makeTestStore()}>{ui}</Provider>)
}

describe('Unit: UF-01 navigation helpers and app shell', () => {
  beforeEach(() => {
    mockPathname = '/admin'
    mockSession = { data: null, status: 'unauthenticated' }
  })

  afterEach(() => {
    cleanup()
  })

  describe('nav-helpers', () => {
    it('matches exact dashboard root and nested sub-routes', () => {
      expect(isNavItemActive('/admin', '/admin', '')).toBe(true)
      expect(isNavItemActive('/admin/', '/admin', '')).toBe(true)
      expect(isNavItemActive('/admin/members', '/admin', '')).toBe(false)
      expect(isNavItemActive('/admin/members', '/admin', '/members')).toBe(true)
      expect(isNavItemActive('/admin/members/123', '/admin', '/members')).toBe(true)
      expect(isNavItemActive('/admin/memberships', '/admin', '/members')).toBe(false)
    })

    it('partitions admin nav into Dashboard, Payments, Members, Payouts plus More', () => {
      const { primaryItems, moreItems } = splitAdminMobileNav(adminNavItems)
      expect(primaryItems.map((i) => i.id)).toEqual([
        'dashboard',
        'payments',
        'members',
        'payouts',
      ])
      expect(moreItems.map((i) => i.id)).not.toContain('dashboard')
      expect(moreItems.map((i) => i.id)).not.toContain('payments')
      expect(moreItems.map((i) => i.id)).not.toContain('members')
      expect(moreItems.map((i) => i.id)).not.toContain('payouts')
      expect(moreItems.length).toBe(adminNavItems.length - 4)
    })
  })

  describe('LandingPage', () => {
    it('shows Login and Register CTAs when signed out', () => {
      render(<LandingPage dashboardHref={null} />)
      expect(screen.getByRole('link', { name: 'Log In' })).toHaveAttribute('href', '/login')
      expect(screen.getByRole('link', { name: 'Get Started' })).toHaveAttribute('href', '/register')
      expect(screen.getByRole('link', { name: /Start Saving Today/i })).toHaveAttribute('href', '/register')
      expect(screen.getByRole('link', { name: /Create Free Account/i })).toHaveAttribute('href', '/register')
      expect(screen.getByRole('link', { name: /Sign In Instead/i })).toHaveAttribute('href', '/login')
      expect(screen.queryByRole('link', { name: /Go to dashboard/i })).toBeNull()
    })

    it('replaces Login and Register CTAs with Go to dashboard when signed in', () => {
      render(<LandingPage dashboardHref='/dashboard/mem-42' />)
      const dashboardLinks = screen.getAllByRole('link', { name: /Go to dashboard/i })
      expect(dashboardLinks.length).toBe(4)
      for (const link of dashboardLinks) {
        expect(link).toHaveAttribute('href', '/dashboard/mem-42')
      }
      expect(screen.queryByRole('link', { name: 'Log In' })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Get Started' })).toBeNull()
      expect(screen.queryByRole('link', { name: /Create Free Account/i })).toBeNull()
    })
  })

  describe('MobileBottomBar', () => {
    it('shows Dashboard, Payments, Members, Payouts + More for OWNER and puts Add member & remaining items in More', () => {
      mockPathname = '/admin'
      render(
        <MobileBottomBar
          role={UserRole.OWNER}
          permissions={ALL_ADMIN_PERMISSIONS}
          homeHref='/admin'
        />,
      )

      const nav = screen.getByRole('navigation', { name: 'Mobile navigation' })
      expect(within(nav).getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/admin')
      expect(within(nav).getByRole('link', { name: 'Payments' })).toHaveAttribute('href', '/admin/verification')
      expect(within(nav).getByRole('link', { name: 'Members' })).toHaveAttribute('href', '/admin/members')
      expect(within(nav).getByRole('link', { name: 'Payouts' })).toHaveAttribute('href', '/admin/disbursements')
      expect(within(nav).getAllByRole('link')).toHaveLength(4)

      // Open the More sheet
      fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByRole('link', { name: 'Add member' })).toHaveAttribute('href', '/admin/members/new')
      expect(within(dialog).getByRole('link', { name: 'Loans' })).toHaveAttribute('href', '/admin/loans')
      expect(within(dialog).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/admin/settings')
      expect(within(dialog).getByRole('button', { name: 'Logout' })).toBeInTheDocument()
    })

    it('hides unpermitted admin sections and Add member for scoped admin', () => {
      render(
        <MobileBottomBar
          role={UserRole.ADMIN}
          permissions={[AdminPermission.MEMBERS_READ]}
          homeHref='/admin'
        />,
      )

      const nav = screen.getByRole('navigation', { name: 'Mobile navigation' })
      expect(within(nav).getByRole('link', { name: 'Dashboard' })).toBeInTheDocument()
      expect(within(nav).getByRole('link', { name: 'Members' })).toBeInTheDocument()
      expect(within(nav).queryByRole('link', { name: 'Payments' })).toBeNull()
      expect(within(nav).queryByRole('link', { name: 'Payouts' })).toBeNull()

      fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).queryByRole('link', { name: 'Add member' })).toBeNull()
      expect(within(dialog).queryByRole('link', { name: 'Settings' })).toBeNull()
    })

    it('shows Home, Savings, Loans, E-ajo + More for members with full More sheet', () => {
      mockPathname = '/dashboard/mem-9'
      render(<MobileBottomBar role={UserRole.USER} homeHref='/dashboard/mem-9' />)

      const nav = screen.getByRole('navigation', { name: 'Mobile navigation' })
      expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/dashboard/mem-9')
      expect(within(nav).getByRole('link', { name: 'Savings' })).toHaveAttribute('href', '/dashboard/mem-9/savings')
      expect(within(nav).getByRole('link', { name: 'Loans' })).toHaveAttribute('href', '/dashboard/mem-9/loans')
      expect(within(nav).getByRole('link', { name: 'E-ajo' })).toHaveAttribute('href', '/dashboard/mem-9/eajo')
      expect(within(nav).getAllByRole('link')).toHaveLength(4)

      fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByRole('link', { name: 'Wallet' })).toHaveAttribute('href', '/dashboard/mem-9/wallet')
      expect(within(dialog).getByRole('link', { name: 'Guarantees' })).toHaveAttribute('href', '/dashboard/mem-9/guarantees')
      expect(within(dialog).getByRole('link', { name: 'Notifications' })).toHaveAttribute('href', '/dashboard/mem-9/notifications')
      expect(within(dialog).getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/dashboard/mem-9/profile')
      expect(within(dialog).getByRole('link', { name: 'Bank accounts' })).toHaveAttribute('href', '/dashboard/mem-9/banks')
      expect(within(dialog).getByRole('link', { name: 'Security' })).toHaveAttribute('href', '/security')
      expect(within(dialog).getByRole('button', { name: 'Logout' })).toBeInTheDocument()
    })
  })

  describe('Sidebar and AddPopUp', () => {
    it('renders sticky Sidebar with plain Add member link and Logo pointing to /admin', () => {
      mockSession = {
        data: { user: { id: 'own-1', role: 'OWNER', name: 'Owner' } },
        status: 'authenticated',
      }
      renderWithStore(
        <Sidebar
          role={UserRole.OWNER}
          data={adminNavItems}
          showSettings
          canCreateMember
          homeHref='/admin'
        />,
      )

      const aside = screen.getByRole('complementary')
      expect(aside.className).toContain('sticky')
      expect(aside.className).toContain('h-dvh')

      const nav = screen.getByRole('navigation', { name: 'Sidebar navigation' })
      expect(nav.className).toContain('overflow-y-auto')
      expect(nav.className).toContain('min-h-0')

      const addMemberLink = screen.getByRole('link', { name: 'Add member' })
      expect(addMemberLink).toHaveAttribute('href', '/admin/members/new')

      const logoLink = screen.getByRole('link', { name: /Crystal Kairos/i })
      expect(logoLink).toHaveAttribute('href', '/admin')
    })

    it('renders member Sidebar Logo pointing to member dashboard and Security link', () => {
      mockSession = {
        data: { user: { id: 'mem-1', role: 'USER', name: 'Ada', email: 'ada@example.test' } },
        status: 'authenticated',
      }
      renderWithStore(
        <Sidebar
          role={UserRole.USER}
          data={userNavItems}
          homeHref='/dashboard/mem-1'
        />,
      )

      expect(screen.getByRole('link', { name: /Crystal Kairos/i })).toHaveAttribute(
        'href',
        '/dashboard/mem-1',
      )
      expect(screen.queryByRole('link', { name: 'Add member' })).toBeNull()
      expect(screen.getByRole('link', { name: 'Security' })).toHaveAttribute('href', '/security')
    })

    it('AddPopUp keeps only New Member with asChild link', () => {
      render(<AddPopUp trigger={<button type='button'>Open Add</button>} />)
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Open Add' }))
      const menuItem = screen.getByRole('menuitem', { name: 'New Member' })
      expect(menuItem.tagName).toBe('A')
      expect(menuItem).toHaveAttribute('href', '/admin/members/new')
      expect(screen.queryByRole('menuitem', { name: /Saving/i })).toBeNull()
      expect(screen.queryByRole('menuitem', { name: /Eajo/i })).toBeNull()
    })
  })

  describe('ErrorBoundary and UnauthorizedActions', () => {
    it('routes UnauthorizedActions signed-in users to dashboard and signed-out users to /', () => {
      const { rerender } = render(
        <UnauthorizedActions user={{ id: 'mem-7', role: 'USER' }} />,
      )
      expect(screen.getByRole('link', { name: /Member Dashboard/i })).toHaveAttribute(
        'href',
        '/dashboard/mem-7',
      )
      expect(screen.queryByRole('link', { name: /Back to Home/i })).toBeNull()

      rerender(<UnauthorizedActions user={null} />)
      expect(screen.getByRole('link', { name: /Back to Home/i })).toHaveAttribute('href', '/')
    })

    it('routes ErrorBoundary Return link to dashboard when authenticated and / when unauthenticated', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      mockSession = {
        data: { user: { id: 'own-1', role: 'OWNER' } },
        status: 'authenticated',
      }
      const { rerender } = render(<ErrorBoundary error={new Error('boom')} />)
      expect(screen.getByRole('link', { name: 'Return to dashboard' })).toHaveAttribute(
        'href',
        '/admin',
      )

      mockSession = { data: null, status: 'unauthenticated' }
      rerender(<ErrorBoundary error={new Error('boom')} />)
      expect(screen.getByRole('link', { name: 'Return home' })).toHaveAttribute('href', '/')
      errSpy.mockRestore()
    })
  })
})
