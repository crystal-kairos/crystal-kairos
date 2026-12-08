'use client'

import { cn } from '@/lib/utils'
import Image from 'next/image'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import logo from '@/public/crv-logo.png'

const Logo = ({
  size = 'small',
  showText = true,
  alignment = 'horizontal',
  href = '/',
  textClassName,
}: {
  size?: 'compact' | 'small' | 'medium' | 'large'
  showText?: boolean
  alignment?: 'horizontal' | 'vertical'
  href?: string
  textClassName?: string
}) => {
  const { t } = useTranslation('common')

  const logoSize = cn(
    'aspect-square',
    size === 'compact'
      ? 'w-6'
      : size === 'small'
        ? 'w-8'
        : size === 'medium'
          ? 'w-16'
          : 'w-24',
  )
  const badgePadding = size === 'compact' ? 'p-1.5 rounded-lg' : 'p-2 rounded-xl'
  const textSizeClass = cn(
    size === 'compact'
      ? 'text-base'
      : size === 'small'
        ? 'text-xl'
        : size === 'medium'
          ? 'text-2xl'
          : 'text-3xl',
  )
  const alignmentClass = cn(
    alignment === 'horizontal' ? 'flex-row' : 'flex-col',
  )

  return (
    <Link
      href={href}
      className={cn(
        'flex items-center justify-center gap-2 min-w-0',
        alignmentClass,
      )}
    >
      <div
        className={cn(
          'w-fit shrink-0 bg-background dark:bg-surface-container-highest flex items-center justify-center shadow-lg',
          badgePadding,
        )}
      >
        <Image src={logo} alt='Logo' className={cn(logoSize)} />
      </div>
      {showText && (
        <span
          className={cn(
            'font-semibold whitespace-nowrap',
            textSizeClass,
            textClassName ?? 'text-on-primary',
          )}
        >
          {t('header.logo.app_name')}
        </span>
      )}
    </Link>
  )
}

export default Logo
