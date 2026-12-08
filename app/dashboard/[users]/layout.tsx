import Header from '@/components/layout/Header'
import MobileBottomBar from '@/components/layout/MobileBottomBar'
import UserSidebar from '@/components/layout/UserSidebar'
import { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { UserRole } from '@/generated/prisma/enums'
import { AuthzError, requireMemberSession } from '@/lib/authz/guards'
import { homePathFor } from '@/lib/authz/redirects'
import { countUnreadInApp } from '@/features/notification/channels/in-app.channel'

interface MemberDashboardLayoutProps {
  children: ReactNode
  params: Promise<{ users: string }>
}

const Layout = async ({ children, params }: MemberDashboardLayoutProps) => {
  const resolvedParams = await params

  let memberId: string
  try {
    memberId = (await requireMemberSession(resolvedParams.users)).id
  } catch (error) {
    if (error instanceof AuthzError && error.code === 'UNAUTHENTICATED') {
      redirect('/login?error=session_expired')
    }
    redirect('/unauthorized')
  }

  const unreadCount = await countUnreadInApp(memberId).catch(() => 0)
  const homeHref = homePathFor(UserRole.USER, memberId)

  return (
    <div className='flex min-h-dvh'>
      <UserSidebar homeHref={homeHref} />
      <div className='flex-1 min-w-0 flex flex-col'>
        <Header
          homeHref={homeHref}
          notificationsHref={`${homeHref}/notifications`}
          unreadCount={unreadCount}
          refreshScope='member'
        />
        <main className='flex-1 p-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-6'>
          {children}
        </main>
        <MobileBottomBar role={UserRole.USER} homeHref={homeHref} />
      </div>
    </div>
  )
}

export default Layout
