import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Submit area for member forms (UF-12).
 *
 * On phones it sticks to the bottom of the screen, just above the fixed bottom bar (UF-01's
 * `MobileBottomBar`, ~3.5rem + the safe area), so the submit button is always reachable and never
 * hidden under the bar. From `md` up it is an ordinary row at the end of the form.
 */
export function StickyFormActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-slot='sticky-form-actions'
      className={cn(
        'sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 -mx-3 px-3 py-3',
        'bg-background/95 backdrop-blur border-t border-outline-variant/40',
        'md:static md:mx-0 md:px-0 md:py-0 md:bg-transparent md:backdrop-blur-none md:border-0',
        className,
      )}
    >
      {children}
    </div>
  )
}

export default StickyFormActions
