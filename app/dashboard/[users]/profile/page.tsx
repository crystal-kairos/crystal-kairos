import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getMemberById } from '@/models/members/query'
import { StatusPill } from '@/components/ui/StatusPill'
import { NextOfKinCard } from '@/components/members/NextOfKinCard'
import { EditNextOfKinDialog } from '@/components/members/EditNextOfKinDialog'
import {
  getMemberPendingProfileChangesAction,
  getMyProfileChangeHistoryAction,
} from '@/models/members/profile-change-actions'
import { ProfileChangeHistory } from '@/components/members/ProfileChangeHistory'
import { PassportPhotoCard } from '@/components/members/PassportPhotoCard'
import { ProfileChangeType } from '@/generated/prisma/enums'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { MembershipNumber } from '@/components/members/MembershipNumber'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { formatDate } from '@/lib/domain/format-date'
import { maskAccountNumber } from '@/lib/domain/profile-change'
import {
  User,
  Phone,
  Mail,
  MapPin,
  Calendar,
  Briefcase,
  Heart,
  ShieldAlert,
  Landmark,
  ArrowRight,
  Sparkles,
} from 'lucide-react'
import Link from 'next/link'
import type { ComponentType, ReactNode } from 'react'

interface PageProps {
  params: Promise<{ users: string }>
}

export default async function ProfilePage({ params }: PageProps) {
  const session = await auth()
  if (!session) {
    redirect('/login')
  }

  const profileId = (await params).users
  const isSelf = session.user.id === profileId
  const isAdmin = session.user.role === 'ADMIN' || session.user.role === 'OWNER'

  // Access Control: Only self or admin/owner can view
  if (!isSelf && !isAdmin) {
    return (
      <div className='flex flex-col items-center justify-center min-h-[50vh] gap-3'>
        <ShieldAlert className='w-12 h-12 text-error' />
        <h3 className='font-bold text-lg text-primary'>Access Denied</h3>
        <p className='text-muted-foreground text-sm max-w-sm text-center'>
          You do not have permission to view this next-of-kin or profile record.
        </p>
      </div>
    )
  }

  const memberResult = await getMemberById(profileId)
  if (!memberResult.success || !memberResult.data) {
    return (
      <div className='p-6 text-center text-muted-foreground font-semibold'>
        Member not found.
      </div>
    )
  }

  const member = memberResult.data
  const info = member.userInfo
  const membership = member.membership

  const pendingChangesRes = await getMemberPendingProfileChangesAction(member.id)
  const isNokPending =
    pendingChangesRes.success &&
    Boolean(
      pendingChangesRes.data?.some(
        (r) => r.changeType === ProfileChangeType.NEXT_OF_KIN,
      ),
    )

  const historyRes = isSelf ? await getMyProfileChangeHistoryAction(10) : null
  const changeHistory = historyRes?.success && historyRes.data ? historyRes.data : []

  // UF-12: members see their old number struck through while the owner's setting is on;
  // staff always see it (owner decision 2026-12-08).
  const showLegacy = isSelf ? await getSocietySetting('showLegacyMembershipNumber') : true

  const interests = membership?.interests ?? []
  const bankAccounts = [...(member.bankAccounts ?? [])].sort(
    (a, b) =>
      Number(b.isPrimary) - Number(a.isPrimary) ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )

  const sectionTitle = 'font-bold text-sm text-primary uppercase tracking-wide'

  return (
    <div className='w-full max-w-3xl mx-auto py-4 md:py-8 flex flex-col gap-6'>
      {/* 1. Summary */}
      <section
        aria-label='Profile summary'
        className='relative rounded-md bg-primary p-5 md:p-6 text-on-primary flex flex-col sm:flex-row sm:items-center justify-between gap-4 overflow-hidden'
      >
        <div className='absolute inset-0 bg-linear-to-r from-primary-container/40 to-transparent pointer-events-none' />

        <div className='relative z-10 flex items-center gap-4 min-w-0'>
          <div className='w-14 h-14 md:w-16 md:h-16 rounded-full bg-on-primary/10 border-2 border-on-primary/20 flex items-center justify-center text-on-primary font-bold text-2xl select-none shrink-0'>
            {member.name.charAt(0).toUpperCase()}
          </div>
          <div className='flex flex-col gap-1 min-w-0'>
            <h2 className='text-xl md:text-2xl font-bold font-heading tracking-tight break-words'>
              {member.name}
            </h2>
            <p className='text-sm text-on-primary/80 flex items-center gap-1.5 min-w-0'>
              <Mail className='w-4 h-4 shrink-0' />
              <span className='truncate'>{member.email}</span>
            </p>
            {membership && (
              <div className='text-xs text-on-primary/80 flex items-center gap-1.5 flex-wrap'>
                <span>Membership no.</span>
                <MembershipNumber
                  number={membership.membershipNumber}
                  legacyNumber={membership.legacyMembershipNumber}
                  showLegacy={showLegacy}
                  fallback='Not assigned yet'
                  copyable
                  numberClassName='text-on-primary font-semibold'
                  legacyClassName='text-on-primary/70'
                  className='[&_button]:text-on-primary/80 [&_button:hover]:text-on-primary'
                />
              </div>
            )}
          </div>
        </div>

        {membership && (
          <div className='relative z-10 flex sm:flex-col items-center sm:items-end gap-2 shrink-0'>
            <span className='text-xs text-on-primary/70 font-semibold tracking-wider uppercase'>
              Membership status
            </span>
            <StatusPill status={membership.status} className='bg-white/10 text-white' />
          </div>
        )}
      </section>

      {/* 2. Passport photo */}
      <section aria-label='Passport photo'>
        <PassportPhotoCard photoUrl={member.photoUrl ?? null} canEdit={isSelf} />
      </section>

      {/* 3. Personal details */}
      <Card className='border-0 bg-surface-container rounded-md shadow-none'>
        <CardHeader className='pb-3 border-b border-outline-variant/30'>
          <CardTitle className='text-sm font-semibold flex items-center gap-2'>
            <User className='w-4 h-4 text-secondary' />
            <span>Personal details</span>
          </CardTitle>
        </CardHeader>
        <CardContent className='p-5 flex flex-col gap-4 text-sm'>
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
            <ProfileField icon={Phone} label='Phone number'>
              <span className='font-mono'>{info?.phoneNumber || 'Not provided'}</span>
            </ProfileField>
            <ProfileField icon={Calendar} label='Date of birth'>
              {formatDate(info?.dateOfBirth, { fallback: 'Not provided' })}
            </ProfileField>
            <ProfileField icon={User} label='Gender'>
              <span className='capitalize'>{info?.gender?.toLowerCase() || 'Not provided'}</span>
            </ProfileField>
            <ProfileField icon={Briefcase} label='Occupation'>
              {info?.occupation || 'Not provided'}
            </ProfileField>
          </div>

          <div className='border-t border-outline-variant/20 pt-3'>
            <ProfileField icon={MapPin} label='Home address'>
              {info?.address || 'Not provided'}
            </ProfileField>
          </div>

          {membership && (
            <div className='grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-outline-variant/20 pt-3'>
              <ProfileField icon={User} label='Referred by'>
                {membership.referralName || 'None'}
              </ProfileField>
              <ProfileField icon={Sparkles} label='Interests'>
                {interests.length === 0 ? (
                  'None'
                ) : (
                  <span className='flex gap-1.5 flex-wrap mt-0.5'>
                    {interests.map((interest) => (
                      <Badge
                        key={interest}
                        variant='outline'
                        className='border-outline-variant/40 bg-surface px-2.5 py-0.5 rounded-full capitalize text-xs font-normal'
                      >
                        {interest.replaceAll('_', ' ').toLowerCase()}
                      </Badge>
                    ))}
                  </span>
                )}
              </ProfileField>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. Next of kin */}
      <section aria-labelledby='profile-next-of-kin' className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-3'>
          <h3 id='profile-next-of-kin' className={`${sectionTitle} flex items-center gap-2`}>
            <Heart className='w-4 h-4 text-secondary' />
            Next of kin
          </h3>
          {isSelf && (
            <EditNextOfKinDialog
              userId={member.id}
              defaultValues={member.nextOfKin}
              isPendingReview={isNokPending}
            />
          )}
        </div>

        {member.nextOfKin ? (
          <NextOfKinCard
            name={member.nextOfKin.name}
            phoneNumber={member.nextOfKin.phoneNumber}
            relationship={member.nextOfKin.relationship}
            occupation={member.nextOfKin.occupation}
            address={member.nextOfKin.address}
            bankName={member.nextOfKin.bankName}
            accountNumber={member.nextOfKin.accountNumber}
            accountName={member.nextOfKin.accountName}
            isPendingReview={isNokPending}
          />
        ) : (
          <div className='p-6 bg-surface-container rounded-md border border-dashed border-outline-variant text-center'>
            <span className='text-xs text-muted-foreground font-medium'>
              No next of kin recorded yet.
            </span>
          </div>
        )}
      </section>

      {/* 5. Bank accounts */}
      <section aria-labelledby='profile-bank-accounts' className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-3'>
          <h3 id='profile-bank-accounts' className={`${sectionTitle} flex items-center gap-2`}>
            <Landmark className='w-4 h-4 text-secondary' />
            Bank accounts
          </h3>
          {isSelf && (
            <Link
              href={`/dashboard/${member.id}/banks`}
              className='text-sm font-semibold text-secondary inline-flex items-center gap-1 hover:underline min-h-11 px-1'
            >
              Manage <ArrowRight className='w-4 h-4' />
            </Link>
          )}
        </div>
        <Card className='border-0 bg-surface-container rounded-md shadow-none'>
          <CardContent className='p-0'>
            {bankAccounts.length === 0 ? (
              <p className='p-5 text-sm text-muted-foreground'>
                {isSelf
                  ? 'No bank account added yet. Add one to receive payouts.'
                  : 'No bank account added yet.'}
              </p>
            ) : (
              <ul className='divide-y divide-outline-variant/30'>
                {bankAccounts.map((account) => (
                  <li key={account.id} className='p-4 flex items-center justify-between gap-3 text-sm'>
                    <div className='flex flex-col min-w-0'>
                      <span className='font-medium truncate'>{account.bankName}</span>
                      <span className='text-xs text-muted-foreground truncate'>
                        <span className='font-mono'>{maskAccountNumber(account.accountNumber)}</span>
                        {' · '}
                        {account.accountName}
                      </span>
                    </div>
                    {account.isPrimary && (
                      <Badge variant='outline' className='shrink-0 text-[11px] font-normal'>
                        Primary
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>

      {/* 6. Change requests */}
      {isSelf && <ProfileChangeHistory items={changeHistory} />}
    </div>
  )
}

function ProfileField({
  icon: Icon,
  label,
  children,
}: {
  icon: ComponentType<{ className?: string }>
  label: string
  children: ReactNode
}) {
  return (
    <div className='flex items-start gap-2.5 min-w-0'>
      <Icon className='w-4 h-4 text-muted-foreground mt-0.5 shrink-0' />
      <div className='flex flex-col gap-0.5 min-w-0'>
        <span className='text-xs text-muted-foreground'>{label}</span>
        <span className='font-medium break-words'>{children}</span>
      </div>
    </div>
  )
}
