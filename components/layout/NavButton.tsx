'use client'

import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import { useDispatch } from 'react-redux'
import { setIsMobileNavOpen } from '@/store/nav.store'

const NavButton = ({
  href,
  label,
  variant,
}: {
  href: string
  label: string
  variant?: 'default' | 'secondary' | 'link'
}) => {
  const { t } = useTranslation('common')
  const dispatch = useDispatch()
  const resolvedVariant =
    variant ??
    (href === '/register'
      ? 'default'
      : href === '/login'
        ? 'secondary'
        : 'link')

  return (
    <Button
      asChild
      variant={resolvedVariant}
      className={cn(
        'w-full cursor-pointer',
        resolvedVariant === 'default' && 'text-on-primary',
        resolvedVariant === 'secondary' && 'text-on-secondary',
      )}
    >
      <Link href={href} onClick={() => dispatch(setIsMobileNavOpen(false))}>
        {t(label)}
      </Link>
    </Button>
  )
}

export default NavButton
