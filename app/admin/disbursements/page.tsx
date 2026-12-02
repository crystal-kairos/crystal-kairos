import { AlertCircle } from 'lucide-react'
import { MoneyOutQueueClient } from '@/components/admin/payments/MoneyOutQueueClient'
import { getMoneyOutQueueAction } from '@/models/admin/paymentReviewActions'

export const dynamic = 'force-dynamic'

/** P3-07: money-out overview (loan disbursements, savings and e-ajo payouts). */
export default async function AdminPayoutsPage() {
  const res = await getMoneyOutQueueAction()
  if (!res.success || !res.data) {
    return (
      <div className='p-4 rounded-lg flex items-start gap-2 text-sm bg-error-container/10 text-error'>
        <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
        <span>The payouts queue could not be loaded: {res.error}</span>
      </div>
    )
  }
  return (
    <div className='container mx-auto py-6 px-2'>
      <MoneyOutQueueClient items={res.data.items} totals={res.data.totals} />
    </div>
  )
}
