import { AlertCircle } from 'lucide-react'
import { PaymentReviewQueueClient } from '@/components/admin/payments/PaymentReviewQueueClient'
import { getPaymentReviewQueueAction, getRecentlyConfirmedAction } from '@/models/admin/paymentReviewActions'
import { requireAnyPermission } from '@/lib/authz/guards'
import { REVIEW_QUEUE_PERMISSIONS } from '@/lib/services/payment-review.service'
import { UserRole } from '@/generated/prisma/enums'

export const dynamic = 'force-dynamic'

const PRODUCTS = ['SAVINGS', 'LOAN', 'FEE', 'EAJO', 'WALLET'] as const

interface PageProps {
  searchParams: Promise<{ tab?: string; product?: string; q?: string; overdue?: string; page?: string }>
}

/** P3-07: one review queue for every member receipt (filters in the URL). */
export default async function AdminPaymentReviewPage({ searchParams }: PageProps) {
  const actor = await requireAnyPermission(REVIEW_QUEUE_PERMISSIONS)
  const sp = await searchParams
  const tab = sp.tab === 'confirmed' ? 'confirmed' : 'queue'
  const page = Math.max(1, Number(sp.page) || 1)
  const product = PRODUCTS.find((p) => p === sp.product) ?? 'ALL'

  const [queueRes, confirmedRes] = await Promise.all([
    tab === 'queue'
      ? getPaymentReviewQueueAction({ product, search: sp.q, overdueOnly: sp.overdue === '1', page })
      : Promise.resolve(null),
    tab === 'confirmed' ? getRecentlyConfirmedAction({ search: sp.q, page }) : Promise.resolve(null),
  ])
  const failed = (queueRes && !queueRes.success && queueRes) || (confirmedRes && !confirmedRes.success && confirmedRes)
  if (failed) {
    return (
      <div className='p-4 rounded-lg flex items-start gap-2 text-sm bg-error-container/10 text-error'>
        <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
        <span>The payment review queue could not be loaded: {failed.error}</span>
      </div>
    )
  }

  return (
    <div className='container mx-auto py-6 px-2'>
      <PaymentReviewQueueClient
        tab={tab}
        queue={queueRes && queueRes.success ? queueRes.data ?? null : null}
        confirmed={confirmedRes && confirmedRes.success ? confirmedRes.data ?? null : null}
        isOwner={actor.role === UserRole.OWNER}
      />
    </div>
  )
}
