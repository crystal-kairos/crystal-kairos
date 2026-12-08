'use client'

import type { ComponentProps } from 'react'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'

/**
 * "Return to dashboard" / "Return home" link for the error and not-found pages (UF-01).
 * A client component so the server-rendered not-found page can use the locale files too.
 * Forwards other props so it works as a `<Button asChild>` child.
 */
export function ReturnHomeLink({
  href,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href' | 'children'> & { href: string }) {
  const { t } = useTranslation('common')
  return (
    <Link href={href} {...props}>
      {href !== '/' ? t('errors_page.return_to_dashboard') : t('errors_page.return_home')}
    </Link>
  )
}
