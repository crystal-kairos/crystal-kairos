import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { getSavingsProductById } from '@/models/savings/query'
import { NewSavingsClient } from '@/components/savings/NewSavingsClient'
import { ShieldAlert, AlertCircle, ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

interface PageProps {
  params: Promise<{ users: string }>
  searchParams: Promise<{
    productId?: string
  }>
}

const NewSavingsPlanPage = async ({ params, searchParams }: PageProps) => {
  const session = await auth()

  if (!session) {
    redirect('/login')
  }

  const profileId = (await params).users
  const isSelf = session.user.id === profileId
  // Only the member subscribes for themselves; staff use the admin flow (D-15).
  if (!isSelf) {
    return (
      <div className='flex flex-col items-center justify-center min-h-[50vh] gap-3'>
        <ShieldAlert className='w-12 h-12 text-error' />
        <h3 className='font-bold text-lg text-primary'>Access Denied</h3>
        <p className='text-muted-foreground text-sm max-w-sm text-center'>
          You do not have permission to configure new savings plans.
        </p>
      </div>
    )
  }

  const query = await searchParams

  const productId = query.productId
  const plansHref = `/dashboard/${profileId}/savings`
  // UF-12: no product chosen → go to the list of savings plans instead of a dead end.
  if (!productId) {
    redirect(plansHref)
  }

  const productResult = await getSavingsProductById(productId)
  if (!productResult.success || !productResult.data || !productResult.data.isActive) {
    return (
      <div className='flex flex-col items-center justify-center min-h-[50vh] gap-3 px-4 text-center'>
        <AlertCircle className='w-12 h-12 text-muted-foreground' />
        <h3 className='font-bold text-lg text-primary'>This savings plan is not available</h3>
        <p className='text-muted-foreground text-sm max-w-sm'>
          It may have been closed or removed. Choose another plan from the list.
        </p>
        <Button asChild className='mt-2 min-h-11'>
          <Link href={plansHref}>
            <ArrowLeft className='w-4 h-4' /> See savings plans
          </Link>
        </Button>
      </div>
    )
  }

  const firstDepositWindowDays = await getSocietySetting('savingsFirstDepositWindowDays')

  return (
    <NewSavingsClient
      userId={profileId}
      product={productResult.data}
      firstDepositWindowDays={firstDepositWindowDays}
    />
  )
}

export default NewSavingsPlanPage
