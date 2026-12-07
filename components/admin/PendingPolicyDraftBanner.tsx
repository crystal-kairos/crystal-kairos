import Link from 'next/link'
import { AlertCircle, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'

export interface PendingPolicyDraftBannerProps {
  draft: {
    id: string
    title: string
    changesCount: number
  } | null | undefined
  /** Whether the signed-in staff member holds POLICY_NOTICES_MANAGE (or is OWNER). */
  canManagePolicyNotices?: boolean
}

/**
 * Banner shown on rate settings pages (loan terms, savings plans) when an unsent
 * policy-update draft is waiting for review and explicit admin dispatch (P4-07, D-09).
 */
export function PendingPolicyDraftBanner({
  draft,
  canManagePolicyNotices = true,
}: PendingPolicyDraftBannerProps) {
  if (!draft || draft.changesCount <= 0) return null

  return (
    <div
      role='status'
      className='bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3'
    >
      <div className='flex items-start gap-3'>
        <AlertCircle className='w-5 h-5 text-amber-600 mt-0.5 shrink-0' />
        <div className='text-xs text-amber-950 dark:text-amber-200'>
          <p className='font-semibold text-sm'>
            Unsent policy-update draft ({draft.changesCount}{' '}
            {draft.changesCount === 1 ? 'change' : 'changes'})
          </p>
          <p className='mt-0.5 text-amber-900/90 dark:text-amber-200/80'>
            Nothing is sent automatically. Existing active loans and ongoing savings plans keep
            their original terms.{' '}
            {canManagePolicyNotices
              ? 'Review, edit, discard, or send this announcement to active members when ready.'
              : 'An administrator with policy-notice permission can review and send this announcement.'}
          </p>
        </div>
      </div>

      {canManagePolicyNotices && (
        <Button
          asChild
          size='sm'
          variant='outline'
          className='shrink-0 border-amber-600/40 bg-background hover:bg-amber-500/10'
        >
          <Link href={`/admin/policy-updates/${draft.id}`}>
            Review draft <ArrowRight className='w-3.5 h-3.5 ml-1.5' />
          </Link>
        </Button>
      )}
    </div>
  )
}
