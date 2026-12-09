import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { getUserEAjoMemberships, getOpenEAjoGroups, getMyEAjoGuaranteeRequests } from '@/models/eajo/query'
import { lagosToday } from '@/lib/domain/dates'
import { EAjoDashboardClient } from '@/components/eajo/EAjoDashboardClient'
import { getGuaranteeUsageRecordsQuery, getMyRecoveryNoticesQuery } from '@/models/recovery/query'
import { GuaranteeUsageRecords } from '@/components/recovery/GuaranteeUsageRecords'
import { RecoveryNoticeBanner } from '@/components/recovery/RecoveryNoticeBanner'
import { MEMBER_PAGE_CONTAINER_CLASS } from '@/components/members/MemberPageHeader'

interface PageProps {
  params: Promise<{ users: string }>
}

const EAjoPage = async ({ params }: PageProps) => {
  const session = await auth()
  if (!session) redirect('/login')

  const profileId = (await params).users
  const isSelf = session.user.id === profileId
  const isAdmin = session.user.role === 'ADMIN' || session.user.role === 'OWNER'

  if (!isSelf && !isAdmin) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] gap-3">
        <ShieldAlert className="w-12 h-12 text-error" />
        <h3 className="font-bold text-lg text-primary">Access Denied</h3>
        <p className="text-muted-foreground text-sm max-w-sm text-center">
          You do not have permission to access this Ajo dashboard.
        </p>
      </div>
    )
  }

  const [membershipsResult, openGroupsResult, guaranteeResult, noticesResult, usageResult] = await Promise.all([
    getUserEAjoMemberships(profileId),
    getOpenEAjoGroups(),
    getMyEAjoGuaranteeRequests(profileId),
    getMyRecoveryNoticesQuery(profileId),
    getGuaranteeUsageRecordsQuery(profileId),
  ])
  // Loan notices are shown on the loan page; e-ajo notices (and guarantor notices) here.
  const recoveryNotices = noticesResult.success ? noticesResult.data.filter((n) => !n.loanId) : []

  return (
    <div className={MEMBER_PAGE_CONTAINER_CLASS}>
      <RecoveryNoticeBanner notices={recoveryNotices} />
      <GuaranteeUsageRecords
        records={usageResult.success ? usageResult.data.filter((r) => r.label.startsWith('E-ajo')) : []}
        role="BORROWER"
      />
      <EAjoDashboardClient
        userId={profileId}
        today={lagosToday()}
        memberships={membershipsResult.success ? membershipsResult.data : []}
        openGroups={openGroupsResult.success ? openGroupsResult.data : []}
        guaranteeRequests={guaranteeResult.success ? guaranteeResult.data : []}
        canActAsGuarantor={isSelf && guaranteeResult.viewerIsGuarantor}
      />
    </div>
  )
}

export default EAjoPage
