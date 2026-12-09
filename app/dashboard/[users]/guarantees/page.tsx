import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { getMyLoanGuaranteeRequests } from '@/models/loans/query'
import { getMyEAjoGuaranteeRequests } from '@/models/eajo/query'
import { LoanGuaranteesClient } from '@/components/loans/LoanGuaranteesClient'
import { EAjoGuaranteesSection } from '@/components/eajo/EAjoGuaranteesSection'
import { getGuaranteeUsageRecordsQuery, getMyRecoveryNoticesQuery } from '@/models/recovery/query'
import { GuaranteeUsageRecords } from '@/components/recovery/GuaranteeUsageRecords'
import { RecoveryNoticeBanner } from '@/components/recovery/RecoveryNoticeBanner'
import { MEMBER_PAGE_CONTAINER_CLASS } from '@/components/members/MemberPageHeader'

interface PageProps {
  params: Promise<{ users: string }>
}

/** Loan and e-ajo guarantee requests addressed to the member (accept / decline; loans also withdraw). */
export default async function GuaranteesPage({ params }: PageProps) {
  const session = await auth()
  if (!session) redirect('/login')

  const profileId = (await params).users
  if (session.user.id !== profileId) {
    return (
      <div className='flex flex-col items-center justify-center min-h-[50vh] gap-3'>
        <ShieldAlert className='w-12 h-12 text-error' />
        <h3 className='font-bold text-lg text-primary'>Access Denied</h3>
        <p className='text-muted-foreground text-sm max-w-sm text-center'>
          You can only see guarantee requests addressed to you.
        </p>
      </div>
    )
  }

  const [loanRes, eajoRes, noticesRes, usageRes] = await Promise.all([
    getMyLoanGuaranteeRequests(profileId),
    getMyEAjoGuaranteeRequests(profileId),
    getMyRecoveryNoticesQuery(profileId),
    getGuaranteeUsageRecordsQuery(profileId),
  ])

  if (!loanRes.success) {
    return (
      <div className='p-6 text-center text-muted-foreground font-semibold'>
        {loanRes.error ?? 'Unable to load guarantee requests.'}
      </div>
    )
  }

  return (
    <div className={MEMBER_PAGE_CONTAINER_CLASS}>
      <RecoveryNoticeBanner
        notices={noticesRes.success ? noticesRes.data.filter((n) => n.role === 'GUARANTOR') : []}
      />
      <GuaranteeUsageRecords records={usageRes.success ? usageRes.data : []} role='GUARANTOR' />
      <LoanGuaranteesClient rows={loanRes.data} canAct={loanRes.viewerIsGuarantor}>
        <EAjoGuaranteesSection
          rows={eajoRes.success ? eajoRes.data : []}
          canAct={eajoRes.viewerIsGuarantor}
          eajoHref={`/dashboard/${profileId}/eajo`}
        />
      </LoanGuaranteesClient>
    </div>
  )
}
