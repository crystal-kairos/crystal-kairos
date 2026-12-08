import Header from '@/components/layout/Header'
import MobileBottomBar from '@/components/layout/MobileBottomBar'
import AdminSidebar from '@/components/layout/AdminSidebar'
import { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { AuthzError, requireStaffSession } from '@/lib/authz/guards'
import { homePathFor } from '@/lib/authz/redirects'
import { countUnreadInApp } from '@/features/notification/channels/in-app.channel'

const Layout = async ({ children }: { children: ReactNode }) => {
  let actor
  try {
    actor = await requireStaffSession()
  } catch (error) {
    if (error instanceof AuthzError && error.code === 'UNAUTHENTICATED') {
      redirect('/login?error=session_expired')
    }
    if (error instanceof AuthzError && error.code === 'MFA_REQUIRED') {
      redirect('/security?reason=mfa_required&callbackUrl=/admin')
    }
    redirect('/unauthorized')
  }

  const unreadCount = await countUnreadInApp(actor.id).catch(() => 0)
  const homeHref = homePathFor(actor.role, actor.id)
  const permissions = Array.from(actor.permissions)

  return (
    <div className='flex min-h-dvh'>
      <AdminSidebar
        role={actor.role}
        permissions={permissions}
        homeHref={homeHref}
      />
      <div className='flex-1 min-w-0 flex flex-col'>
        <Header
          homeHref={homeHref}
          notificationsHref='/admin/notifications'
          unreadCount={unreadCount}
          refreshScope='admin'
        />
        <main className='flex-1 p-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-6'>
          {children}
        </main>
        <MobileBottomBar
          role={actor.role}
          permissions={permissions}
          homeHref={homeHref}
        />
      </div>
    </div>
  )
}

export default Layout
