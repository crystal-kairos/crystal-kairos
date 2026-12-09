import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getMemberById, getMemberEAjoParticipations, getMemberRecentSubmissions } from '@/models/members/query'
import { getUserLedgerBalances, getMemberRecentMoneyActivity } from '@/models/transactions/actions'
import { MemberDashboardBento } from '@/components/members/MemberDashboardBento'
import { MEMBER_PAGE_CONTAINER_CLASS } from '@/components/members/MemberPageHeader'
import { ProfileCompletionCard } from '@/components/members/ProfileCompletionCard'
import { GuaranteeRequestsNotice } from '@/components/members/GuaranteeRequestsNotice'
import { getProfileCompletion } from '@/lib/services/profile.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { getActiveSocietyBankAccountAction } from '@/models/members/actions'
import { ShieldAlert } from 'lucide-react'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ users: string }>
}

const UserPage = async ({ params }: PageProps) => {
  const session = await auth()

  if (!session) {
    redirect('/login')
  }

  const profileId = (await params).users
  const isSelf = session.user.id === profileId
  const isAdmin = session.user.role === 'ADMIN' || session.user.role === 'OWNER'

  // Access Control: Only self or admin/owner can view the user dashboard
  if (!isSelf && !isAdmin) {
    return (
      <div className='flex flex-col items-center justify-center min-h-[50vh] gap-3'>
        <ShieldAlert className='w-12 h-12 text-error' />
        <h3 className='font-bold text-lg text-primary'>Access Denied</h3>
        <p className='text-muted-foreground text-sm max-w-sm text-center'>
          You do not have permission to access this member dashboard.
        </p>
      </div>
    )
  }

  // Fetch member info, e-ajo participations, wallet balance, recent activity/receipts, profile completion, society account, and legacy-number setting concurrently
  const [
    memberResult,
    eajoResult,
    balancesResult,
    activityResult,
    recentReceiptsResult,
    profileCompletionReport,
    societyAccountResult,
    showLegacyMembershipNumber,
  ] = await Promise.all([
    getMemberById(profileId),
    getMemberEAjoParticipations(profileId),
    getUserLedgerBalances(profileId),
    getMemberRecentMoneyActivity(profileId, { limit: 5 }),
    getMemberRecentSubmissions(profileId, 5),
    getProfileCompletion(profileId),
    getActiveSocietyBankAccountAction(),
    getSocietySetting('showLegacyMembershipNumber'),
  ])

  if (!memberResult.success || !memberResult.data) {
    return (
      <div className='p-6 text-center text-muted-foreground font-semibold'>
        Member not found.
      </div>
    )
  }

  const member = memberResult.data
  const ajoRecords = eajoResult.success && eajoResult.data ? eajoResult.data : []
  const balances =
    balancesResult.success && balancesResult.data
      ? balancesResult.data
      : { generalWalletBalance: 0, availableWallet: 0, heldBalance: 0 }
  const moneyActivity = activityResult.success && activityResult.data ? activityResult.data : []
  const recentReceipts = recentReceiptsResult.success && recentReceiptsResult.data ? recentReceiptsResult.data : []
  const societyAccount =
    societyAccountResult.success && societyAccountResult.data ? societyAccountResult.data : null

  return (
    <div className={MEMBER_PAGE_CONTAINER_CLASS}>
      <MemberDashboardBento
        userId={profileId}
        memberName={member.name}
        membershipNumber={member.membership?.membershipNumber}
        legacyMembershipNumber={member.membership?.legacyMembershipNumber}
        // Members see the old number only while the setting is on; staff always see it (UF-07 / UF-10).
        showLegacyMembershipNumber={isSelf ? showLegacyMembershipNumber : true}
        societyAccount={societyAccount}
        notices={
          <>
            {isSelf && <GuaranteeRequestsNotice userId={profileId} />}
            <ProfileCompletionCard report={profileCompletionReport} userId={profileId} />
          </>
        }
        walletBalance={balances.availableWallet}
        heldBalance={balances.heldBalance}
        ajoRecords={ajoRecords}
        moneyActivity={moneyActivity}
        recentReceipts={recentReceipts}
        hasBankAccounts={(member.bankAccounts || []).length > 0}
        hasNextOfKin={member.nextOfKin !== null}
      />
    </div>
  )
}

export default UserPage
