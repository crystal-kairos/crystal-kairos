'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

interface HorizontalScrollStripProps {
  children: React.ReactNode
  /**
   * Change this value whenever the selected tab or filter chip changes so the strip
   * automatically scrolls the active item into view on narrow screens.
   */
  activeKey?: string | number | null
  as?: 'div' | 'nav'
  role?: React.AriaRole
  'aria-label'?: string
  label?: string
  className?: string
  contentClassName?: string
}

const ACTIVE_ITEM_SELECTOR =
  '[aria-selected="true"], [aria-current], [aria-pressed="true"], [data-active="true"]'

/**
 * UF-14: Single-row horizontally scrollable strip for queue filter chips and tab bars.
 * Shows edge fades when items overflow and automatically keeps the selected item visible
 * on phones (e.g. the Society tab on /admin/settings at 393 px).
 */
export function HorizontalScrollStrip({
  children,
  activeKey,
  as = 'div',
  role,
  'aria-label': ariaLabelProp,
  label,
  className,
  contentClassName,
}: HorizontalScrollStripProps) {
  const ariaLabel = ariaLabelProp ?? label
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [canScrollLeft, setCanScrollLeft] = React.useState(false)
  const [canScrollRight, setCanScrollRight] = React.useState(false)

  const updateEdges = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { scrollLeft, scrollWidth, clientWidth } = el
    setCanScrollLeft(scrollLeft > 4)
    setCanScrollRight(scrollWidth - clientWidth - scrollLeft > 4)
  }, [])

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    updateEdges()
    const onScroll = () => updateEdges()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', updateEdges)

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateEdges())
      ro.observe(el)
    }

    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', updateEdges)
      ro?.disconnect()
    }
  }, [updateEdges])

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const activeEl = el.querySelector<HTMLElement>(ACTIVE_ITEM_SELECTOR)
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center',
      })
    }
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updateEdges) : null
    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf)
      }
    }
  }, [activeKey, updateEdges])

  const Wrapper = as

  return (
    <Wrapper
      className={cn('relative min-w-0 w-full', className)}
      aria-label={as === 'nav' ? ariaLabel : undefined}
    >
      <div
        ref={scrollRef}
        role={role}
        aria-label={as !== 'nav' ? ariaLabel : undefined}
        data-slot='horizontal-scroll-strip'
        className={cn(
          'flex flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap scrollbar-none pb-0.5',
          contentClassName,
        )}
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
    </Wrapper>
  )
}
