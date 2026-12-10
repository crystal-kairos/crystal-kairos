import { PassportPhotoCard } from '@/components/members/PassportPhotoCard'
import { auth } from '@/auth'
import Details from '@/components/admin/members/Details'
import DetailsHeader from '@/components/admin/members/DetailsHeader'
import { Button } from '@/components/ui/button'
import { MembershipStatus, ProfileChangeType } from '@/generated/prisma/enums'
import { getMemberById, getMemberOverviewForStaff } from '@/models/members/query'
import { MemberOverview } from '@/components/admin/members/MemberOverview'
import { getMemberPendingProfileChangesAction } from '@/models/members/profile-change-actions'
import Link from 'next/link'
import { EnrolOnBehalf } from '@/components/admin/members/EnrolOnBehalf'
import { requireStaffSession } from '@/lib/authz/guards'
import { hasPermissionInSet } from '@/lib/authz/permissions'
import { AdminPermission } from '@/generated/prisma/enums'
import { getAllSavingsProducts } from '@/models/admin/query'
import { getOpenEAjoGroups } from '@/models/eajo/query'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import {
  BANK_NAME_OVERRIDE_PERMISSIONS,
  BANK_NAME_POLICY_LABELS,
  evaluateBankAccountNamePolicy,
  normaliseBankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import type { BankNamePolicyView } from '@/components/admin/members/BankInfo'
import { AccountSecurityPanel } from '@/components/admin/AccountSecurityPanel'
import { getAccountSecurityStatus } from '@/lib/services/account-security.service'

const MemberDetailsPage = async ({
  params,
}: {
  params: Promise<{ memberId: string }>
}) => {
  const { memberId } = await params
  const memberDetails = (await getMemberById(memberId)).data
  const session = await auth()

  if (!session) return null

  const adminId = session.user.id

  if (!memberDetails) {
    return (
      <div className='flex flex-col justify-center items-center gap-5'>
        <p>Member not found</p>
        <Button asChild className='text-on-primary rounded-sm'>
          <Link href='/admin/members'>Back to members</Link>
        </Button>
      </div>
    )
  }

  const nextOfKin = memberDetails.nextOfKin

  // OQ-23 / UF-05: staff may enrol an approved member on their behalf only when enabled in society settings.
  const actor = await requireStaffSession()
  const isApprovedMember = memberDetails.membership?.status === MembershipStatus.APPROVED
  const [allowStaffEnrolSavings, allowStaffEnrolEAjo] = isApprovedMember
    ? await Promise.all([
        getSocietySetting('allowStaffEnrolSavings'),
        getSocietySetting('allowStaffEnrolEAjo'),
      ])
    : [false, false]
  const canSavings =
    isApprovedMember &&
    allowStaffEnrolSavings &&
    hasPermissionInSet(actor.role, actor.permissions, AdminPermission.SAVINGS_MANAGE)
  const canEAjo =
    isApprovedMember &&
    allowStaffEnrolEAjo &&
    hasPermissionInSet(actor.role, actor.permissions, AdminPermission.EAJO_MANAGE)
  const [productsRes, groupsRes] = await Promise.all([
    canSavings ? getAllSavingsProducts() : Promise.resolve(null),
    canEAjo ? getOpenEAjoGroups() : Promise.resolve(null),
  ])
  const enrolProducts = productsRes?.success
    ? productsRes.data
        .filter((p) => p.isActive && p.termRates.length > 0)
        .map((p) => ({
          id: p.id,
          title: p.title,
          type: p.type as 'FIXED' | 'REGULAR' | 'STAGGERED',
          termRates: p.termRates.map((t) => ({ durationMonths: t.durationMonths, ratePercent: Number(t.ratePercent) })),
        }))
    : null
  const enrolGroups = groupsRes?.success
    ? groupsRes.data.map((g) => ({
        id: g.id,
        title: g.title,
        totalSlots: g.totalSlots,
        contributionAmount: g.contributionAmount,
        availableSlots: g.availableSlots,
      }))
    : null

  // UF-10: mini-dashboard; each card only if this viewer has its permission.
  const [pendingChangesRes, overviewRes] = await Promise.all([
    getMemberPendingProfileChangesAction(memberId),
    getMemberOverviewForStaff(memberId),
  ])
  const overview = overviewRes.success ? overviewRes.data : null
  // OQ-42 / F-01: account-security controls (null when this staff member may change nothing).
  const accountSecurity = await getAccountSecurityStatus(actor, memberDetails.id)
  const pendingChanges =
    pendingChangesRes.success && pendingChangesRes.data
      ? pendingChangesRes.data
      : []
  const hasPendingBankChange = pendingChanges.some(
    (r) =>
      r.changeType === ProfileChangeType.PRIMARY_BANK ||
      r.changeType === ProfileChangeType.BANK_DETAILS,
  )
  const hasPendingNokChange = pendingChanges.some(
    (r) => r.changeType === ProfileChangeType.NEXT_OF_KIN,
  )

  // UF-09: show which accounts fail the live bank name policy; staff with the profile permissions
  // can accept one with a written reason and step-up.
  const bankNamePolicySetting = normaliseBankNamePolicy(await getSocietySetting('bankNamePolicy'))
  const bankNamePolicy: BankNamePolicyView = {
    memberId: memberDetails.id,
    memberName: memberDetails.name,
    policyLabel: BANK_NAME_POLICY_LABELS[bankNamePolicySetting],
    canOverride: hasPermissionInSet(actor.role, actor.permissions, BANK_NAME_OVERRIDE_PERMISSIONS, 'ANY'),
    accounts: Object.fromEntries(
      memberDetails.bankAccounts.map((account) => {
        const check = evaluateBankAccountNamePolicy(memberDetails.name, account, bankNamePolicySetting)
        return [account.id, { compliant: check.compliant, overridden: check.overridden, reason: check.reason }]
      }),
    ),
  }

  return (
    <div>
      <DetailsHeader
        name={memberDetails.name}
        membershipNumber={memberDetails.membership?.membershipNumber ?? null}
        legacyMembershipNumber={memberDetails.membership?.legacyMembershipNumber ?? null}
        canEditLegacyNumber={Boolean(overview?.access.canEditLegacyNumber && memberDetails.membership)}
        status={memberDetails.membership?.status ?? MembershipStatus.PENDING}
        userId={memberDetails.id}
        adminId={adminId}
        userEmail={memberDetails.email}
      />
      {overview ? (
        <MemberOverview access={overview.access} overview={overview.overview} />
      ) : (
        <p role='alert' className='mb-6 text-sm text-error'>
          The member overview could not be loaded{overviewRes.success ? '' : `: ${overviewRes.error}`}.
        </p>
      )}
      {accountSecurity ? (
        <AccountSecurityPanel userId={memberDetails.id} userName={memberDetails.name} status={accountSecurity} />
      ) : null}
      <div className='max-w-md mt-4 mb-6'>
        <PassportPhotoCard photoUrl={memberDetails.photoUrl ?? null} canEdit={false} />
      </div>
      <EnrolOnBehalf
        memberId={memberDetails.id}
        memberName={memberDetails.name}
        products={canSavings ? enrolProducts ?? [] : null}
        groups={canEAjo ? enrolGroups ?? [] : null}
      />
      <Details
        personalInfo={{
          name: memberDetails.name,
          email: memberDetails.email,
          address: memberDetails.userInfo?.address,
          phone: memberDetails.userInfo?.phoneNumber,
          dateOfBirth: memberDetails.userInfo?.dateOfBirth,
          gender: memberDetails.userInfo?.gender,
          occupation: memberDetails.userInfo?.occupation,
        }}
        bankInfo={memberDetails.bankAccounts}
        nextOfKinInfo={{
          name: memberDetails.nextOfKin?.name,
          accountName: nextOfKin?.accountName,
          accountNumber: nextOfKin?.accountNumber,
          address: nextOfKin?.address,
          bankName: nextOfKin?.bankName,
          occupation: nextOfKin?.occupation,
          phoneNumber: nextOfKin?.phoneNumber,
          relationship: nextOfKin?.relationship,
        }}
        rejectionReason={memberDetails.membership?.rejectionReason || ''}
        isRejected={
          memberDetails.membership?.status === MembershipStatus.REJECTED
        }
        hasPendingBankChange={hasPendingBankChange}
        hasPendingNokChange={hasPendingNokChange}
        bankNamePolicy={bankNamePolicy}
      />
    </div>
  )
}

export default MemberDetailsPage
