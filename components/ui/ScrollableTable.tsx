'use client'

import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ScrollableTableProps extends React.ComponentProps<'div'> {
  /** Optional class applied to the inner horizontal scroll viewport. */
  viewportClassName?: string
  /** Label shown above the table when more columns lie off-screen to the right. */
  hint?: string
}

/**
 * UF-14: Wraps a wide table with visible horizontal-scroll affordances (edge fades and a
 * swipe hint when columns extend past the right edge) so status and action columns are never
 * silently clipped on phones or narrow screens.
 */
export function ScrollableTable({
  children,
  className,
  viewportClassName,
  hint = 'Swipe for more',
  ...props
}: ScrollableTableProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [canScrollLeft, setCanScrollLeft] = React.useState(false)
  const [canScrollRight, setCanScrollRight] = React.useState(false)

  const updateScrollState = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { scrollLeft, scrollWidth, clientWidth } = el
    setCanScrollLeft(scrollLeft > 4)
    setCanScrollRight(scrollWidth - clientWidth - scrollLeft > 4)
  }, [])

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    updateScrollState()
    const onScroll = () => updateScrollState()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', updateScrollState)

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateScrollState())
      ro.observe(el)
      if (el.firstElementChild) {
        ro.observe(el.firstElementChild)
      }
    }

    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', updateScrollState)
      ro?.disconnect()
    }
  }, [updateScrollState])

  return (
    <div
      data-slot='scrollable-table'
      className={cn('relative w-full', className)}
      {...props}
    >
      {canScrollRight ? (
        <div
          aria-hidden='true'
          data-slot='table-scroll-hint'
          className='flex items-center justify-end gap-1 border-b border-outline-variant/15 bg-muted/30 px-3 py-1 text-[11px] font-medium text-muted-foreground'
        >
          <span>{hint}</span>
          <ChevronRight className='h-3.5 w-3.5' />
        </div>
      ) : null}

      <div className='relative w-full'>
        <div
          ref={scrollRef}
          data-slot='table-container'
          className={cn('relative w-full overflow-x-auto', viewportClassName)}
        >
          {children}
        </div>

        <div
          aria-hidden='true'
          className={cn(
            'pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-background/90 to-transparent transition-opacity duration-150',
            canScrollLeft ? 'opacity-100' : 'opacity-0',
          )}
        />
        <div
          aria-hidden='true'
          className={cn(
            'pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background/95 via-background/60 to-transparent transition-opacity duration-150',
            canScrollRight ? 'opacity-100' : 'opacity-0',
          )}
        />
      </div>
    </div>
  )
}
