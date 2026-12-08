import { navItems } from './data'
import NavButton from './NavButton'

const PublicDesktopNav = ({
  dashboardHref = null,
}: {
  dashboardHref?: string | null
}) => {
  const visibleItems = dashboardHref
    ? navItems.filter((item) => item.id !== 'login' && item.id !== 'register')
    : navItems

  return (
    <div className='flex gap-1 items-center'>
      {visibleItems.map((item) => (
        <NavButton key={item.id} href={item.href} label={item.label} />
      ))}
      {dashboardHref ? (
        <NavButton
          href={dashboardHref}
          label='header.nav_items.go_to_dashboard'
          variant='default'
        />
      ) : null}
    </div>
  )
}

export default PublicDesktopNav
