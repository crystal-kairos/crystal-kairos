import React from 'react'
import { cn } from '@/lib/utils'

/**
 * Shared top-level layout wrapper for member dashboard and hub pages (UF-11).
 * Keeps horizontal gutters and top spacing uniform across Dashboard, Savings, Loans,
 * E-ajo, Wallet, and Guarantees on both phone (393 px) and laptop (1366 px) viewports.
 */
export const MEMBER_PAGE_CONTAINER_CLASS =
  'w-full max-w-5xl mx-auto px-1 sm:px-3 py-3 sm:py-5 flex flex-col gap-5 sm:gap-6'

export interface MemberPageHeaderProps {
  title: string
  description?: string
  /** Optional metadata row below the description (e.g. membership number on the dashboard). */
  meta?: React.ReactNode
  /** Optional primary action or desktop badge aligned to the right on larger screens. */
  action?: React.ReactNode
  className?: string
}

/**
 * Unified header for member pages (UF-11): title, optional description, optional meta row,
 * and optional action. Replaces ad-hoc page headers and redundant "Back to Dashboard" links.
 */
export function MemberPageHeader({
  title,
  description,
  meta,
  action,
  className,
}: MemberPageHeaderProps) {
  return (
    <header
      className={cn(
        'flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4',
        className,
      )}
    >
      <div className='min-w-0'>
        <h1 className='text-xl sm:text-2xl font-bold font-heading text-primary leading-tight'>
          {title}
        </h1>
        {description ? (
          <p className='text-muted-foreground text-sm mt-1 leading-relaxed'>
            {description}
          </p>
        ) : null}
        {meta ? <div className='mt-2'>{meta}</div> : null}
      </div>
      {action ? (
        <div className='shrink-0 flex items-center gap-2'>{action}</div>
      ) : null}
    </header>
  )
}

export default MemberPageHeader
