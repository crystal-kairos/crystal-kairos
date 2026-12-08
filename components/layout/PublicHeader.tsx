import Logo from '../common/Logo'
import PublicDesktopNav from './PublicDesktopNav'
import PublicMobileNav, { PublicMobileMenuTrigger } from './PublicMobileNav'
import { getValidSessionUser } from '@/lib/authz/session-home'

interface PublicHeaderProps {
  /** Optional pre-resolved dashboard path; when omitted, reads the session on the server. */
  dashboardHref?: string | null
}

const PublicHeader = async ({ dashboardHref }: PublicHeaderProps = {}) => {
  const resolvedDashboardHref =
    dashboardHref !== undefined
      ? dashboardHref
      : ((await getValidSessionUser())?.homePath ?? null)

  return (
    <nav>
      <div className='w-[90%] max-w-300 mx-auto py-3 flex justify-between items-center'>
        <Logo href='/' textClassName='text-primary dark:text-foreground' />

        <div className='hidden md:flex'>
          <PublicDesktopNav dashboardHref={resolvedDashboardHref} />
        </div>

        <div className='flex md:hidden'>
          <PublicMobileMenuTrigger />
          <PublicMobileNav dashboardHref={resolvedDashboardHref} />
        </div>
      </div>
    </nav>
  )
}

export default PublicHeader
