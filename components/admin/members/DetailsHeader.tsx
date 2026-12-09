'use client'

import BreadCrumb from '@/components/molecules/BreadCrumb'
import StatusChip from '@/components/molecules/StatusChip'
import { MembershipStatus } from '@/generated/prisma/enums'
import { MembershipNumber } from '@/components/members/MembershipNumber'
import { LegacyMembershipNumberEditor } from './LegacyMembershipNumberEditor'
import { breadcrumbData } from './data'
import { cn } from '@/lib/utils'
import { useSelector } from 'react-redux'
import { RootState } from '@/store'
import { useTranslation } from 'react-i18next'
import ApproveMemberDialog from './ApproveMemberDialog'
import RejectMembershipDialog from './RejectMembershipDialog'

interface Props {
  name: string
  membershipNumber: string | null
  /** UF-07 / UF-10: staff always see the old number here, whatever the member-facing setting says. */
  legacyMembershipNumber?: string | null
  /** UF-10: staff with MEMBERS_CREATE (or the OWNER) may add, correct or remove the old number. */
  canEditLegacyNumber?: boolean
  status: MembershipStatus
  userId: string
  adminId: string
  userEmail: string
}

const DetailsHeader = ({
  name,
  membershipNumber,
  legacyMembershipNumber = null,
  canEditLegacyNumber = false,
  status,
  userId,
  adminId,
  userEmail,
}: Props) => {
  const { sidebarIsCollapsed } = useSelector((store: RootState) => store.nav)
  const { t } = useTranslation('admin-members')

  return (
    <div className='mb-6'>
      <div className='mb-3'>
        <BreadCrumb data={breadcrumbData} />
      </div>

      <h2 className='text-4xl font-bold'>{name}</h2>

      <div
        className={cn(
          'flex flex-col sm:flex-row sm:justify-between sm:items-end',
          sidebarIsCollapsed
            ? 'md:flex-row'
            : 'md:flex-col md:items-start lg:flex-row lg:items-end',
        )}
      >
        <section className='flex flex-wrap items-center gap-2 mb-2'>
          <span className='flex flex-wrap items-center gap-1 text-xs text-muted-foreground'>
            {t('details.header.membership_number')}:{' '}
            <MembershipNumber
              number={membershipNumber}
              legacyNumber={legacyMembershipNumber}
              showLegacy
              copyable
              fallback={t('details.header.not_yet_assigned')}
              copyLabel={t('details.header.copy')}
              copiedMessage={t('details.header.copied_to_clipboard')}
              numberClassName='text-xs'
            />
          </span>
          {canEditLegacyNumber ? (
            <LegacyMembershipNumberEditor
              memberId={userId}
              memberName={name}
              currentValue={legacyMembershipNumber}
            />
          ) : null}

          <StatusChip status={status} />
        </section>

        {status === MembershipStatus.PENDING && (
          <section className='flex gap-2'>
            <RejectMembershipDialog
              userId={userId}
              name={name}
              adminId={adminId}
            />
            <ApproveMemberDialog
              userId={userId}
              name={name}
              adminId={adminId}
              userEmail={userEmail}
            />
          </section>
        )}
      </div>
    </div>
  )
}

export default DetailsHeader
