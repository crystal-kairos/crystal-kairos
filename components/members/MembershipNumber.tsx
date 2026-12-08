'use client'

import { useState } from 'react'
import { CheckCheck, ClipboardIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { COPIED_TIMEOUT } from '@/lib/constants'
import { cn } from '@/lib/utils'

export interface MembershipNumberProps {
  /** The canonical new membership number (e.g. "CK-000042"). */
  number: string | null | undefined
  /** Optional legacy membership number from pre-app society records. */
  legacyNumber?: string | null
  /**
   * Whether to show the legacy number next to the new one.
   * Staff views pass `true`; member views pass the `showLegacyMembershipNumber` setting.
   */
  showLegacy?: boolean
  /** Shown when `number` has not been assigned yet. */
  fallback?: string
  /** When true, renders a copy button that always copies `number` (never `legacyNumber`). */
  copyable?: boolean
  copyLabel?: string
  copiedMessage?: string
  className?: string
  numberClassName?: string
  legacyClassName?: string
}

/**
 * Shared display for a member's canonical membership number and optional old number (UF-07).
 *
 * - The new number is displayed normally.
 * - When `showLegacy` is true and `legacyNumber` is present, the old number is shown next to it,
 *   struck through, with "(old)".
 * - Copying always copies the new number, never the old one.
 */
export function MembershipNumber({
  number,
  legacyNumber,
  showLegacy = true,
  fallback = 'Not assigned',
  copyable = false,
  copyLabel = 'Copy membership number',
  copiedMessage = 'Membership number copied to clipboard',
  className,
  numberClassName,
  legacyClassName,
}: MembershipNumberProps) {
  const [copied, setCopied] = useState(false)

  const cleanNumber = number?.trim() || null
  const cleanLegacy = legacyNumber?.trim() || null
  const shouldShowLegacy = Boolean(showLegacy && cleanLegacy)

  const handleCopy = async () => {
    if (!cleanNumber) return
    try {
      await navigator.clipboard.writeText(cleanNumber)
      setCopied(true)
      toast.success(copiedMessage)
      setTimeout(() => setCopied(false), COPIED_TIMEOUT)
    } catch {
      toast.error('Unable to copy membership number.')
    }
  }

  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5', className)}>
      {cleanNumber ? (
        <span className={cn('font-mono text-foreground', numberClassName)}>
          {cleanNumber}
        </span>
      ) : (
        <span className='text-muted-foreground'>{fallback}</span>
      )}

      {shouldShowLegacy && (
        <span
          className={cn(
            'inline-flex items-center gap-1 text-xs text-muted-foreground',
            legacyClassName,
          )}
        >
          <span className='line-through font-mono'>{cleanLegacy}</span>
          <span>(old)</span>
        </span>
      )}

      {copyable && cleanNumber && (
        <Button
          type='button'
          variant='ghost'
          size='icon-sm'
          onClick={handleCopy}
          aria-label={copyLabel}
          title={copyLabel}
          className={cn(
            'h-6 w-6 shrink-0',
            copied ? 'text-success hover:text-success' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {copied ? <CheckCheck className='h-3.5 w-3.5' /> : <ClipboardIcon className='h-3.5 w-3.5' />}
        </Button>
      )}
    </span>
  )
}

export default MembershipNumber
