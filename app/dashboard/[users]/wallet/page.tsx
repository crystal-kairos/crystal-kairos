import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getMemberWalletPage } from '@/models/wallet/query'
import { MemberWalletClient } from '@/components/wallet/MemberWalletClient'
import { MemberPageHeader, MEMBER_PAGE_CONTAINER_CLASS } from '@/components/members/MemberPageHeader'

interface PageProps {
  params: Promise<{ users: string }>
}

/** Member wallet: balances, withdrawal requests and history (P3-08). Staff with wallet permissions may view. */
export default async function WalletPage({ params }: PageProps) {
  const session = await auth()
  if (!session) redirect('/login')

  const profileId = (await params).users
  const res = await getMemberWalletPage(profileId)

  if (!res.success || !res.data) {
    return (
      <div className='p-6 text-center text-muted-foreground font-semibold'>
        {res.error ?? 'Unable to load the wallet.'}
      </div>
    )
  }

  return (
    <div className={MEMBER_PAGE_CONTAINER_CLASS}>
      <MemberPageHeader
        title='Wallet'
        description='Money in your wallet pays overdue loan and e-ajo amounts automatically. You can also withdraw it to your bank account.'
      />
      <MemberWalletClient userId={profileId} data={res.data} canAct={session.user.id === profileId} />
    </div>
  )
}
