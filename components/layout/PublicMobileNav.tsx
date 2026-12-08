'use client'

import { cn } from '@/lib/utils'
import { RootState } from '@/store'
import { setIsMobileNavOpen } from '@/store/nav.store'
import { useDispatch, useSelector } from 'react-redux'
import Logo from '../common/Logo'
import { Button } from '../ui/button'
import { SquareMenu, X } from 'lucide-react'
import { navItems } from './data'
import NavButton from './NavButton'
import { useTranslation } from 'react-i18next'

export const PublicMobileMenuTrigger = () => {
  const dispatch = useDispatch()
  const { t } = useTranslation('common')

  return (
    <Button
      type='button'
      size='icon'
      variant='outline'
      aria-label={t('header.open_menu')}
      className='cursor-pointer'
      onClick={() => dispatch(setIsMobileNavOpen(true))}
    >
      <SquareMenu />
    </Button>
  )
}

const PublicMobileNav = ({
  dashboardHref = null,
}: {
  dashboardHref?: string | null
}) => {
  const { isMobileNavOpen } = useSelector((store: RootState) => store.nav)
  const dispatch = useDispatch()
  const { t } = useTranslation('common')

  const handleClose = () => {
    dispatch(setIsMobileNavOpen(false))
  }

  const visibleItems = dashboardHref
    ? navItems.filter((item) => item.id !== 'login' && item.id !== 'register')
    : navItems

  return (
    <div
      className={cn(
        'w-full fixed h-dvh top-0 bg-black/30 backdrop-blur-sm transition-all z-50',
        isMobileNavOpen ? 'left-0' : 'left-[-5000px]',
      )}
      onClick={handleClose}
    >
      <div
        className='w-[300px] h-full bg-background text-foreground flex flex-col'
        onClick={(e) => e.stopPropagation()}
      >
        <div className='flex justify-between items-center px-3 py-2 border-b border-outline-variant'>
          <Logo
            size='compact'
            href='/'
            textClassName='text-primary dark:text-foreground'
          />
          <Button
            type='button'
            onClick={handleClose}
            variant='outline'
            size='icon'
            aria-label={t('header.close_menu')}
            className='cursor-pointer'
          >
            <X />
          </Button>
        </div>

        <div className='p-3 flex flex-col gap-2 overflow-y-auto'>
          {visibleItems.map((item) => (
            <NavButton href={item.href} label={item.label} key={item.id} />
          ))}
          {dashboardHref ? (
            <NavButton
              href={dashboardHref}
              label='header.nav_items.go_to_dashboard'
              variant='default'
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default PublicMobileNav
