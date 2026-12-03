// Server-only (no 'use server': these must not be callable from the browser).
import { prisma } from '@/lib/prisma'
import { getRequiredEnv } from '@/lib/env'
import { format } from 'date-fns'
import { AdminPermission, NotificationEventType } from '@/generated/prisma/enums'
import { notify } from '../notification.service'
import { getStaffRecipientIds } from '../recipients'
import { sendAccountEmail } from '../templates/template.service'

// P4-03: these account emails are rendered from editable system templates
// (`templates/system/defaults.ts`; edited copies are stored as template revisions).

export const onMemberRegistered = async (userId: string) => {
  const appUrl = getRequiredEnv('NEXT_PUBLIC_APP_URL')

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
  })
  if (!user) return

  // 1. Email to the new member
  await sendAccountEmail({
    key: 'member-application-received',
    to: user.email,
    type: NotificationEventType.MEMBER_REGISTERED,
    recipientId: user.id,
    variables: { memberName: user.name, applicationDate: format(new Date(), 'MMMM d, yyyy'), appUrl },
  })

  // 2. Staff who approve members: one in-app + one email notification each (P4-02). Replaces the
  //    single ADMIN_EMAIL message, which was stored against whichever user happened to be OWNER.
  const staffIds = await getStaffRecipientIds([AdminPermission.MEMBERS_APPROVE])
  await notify({
    event: NotificationEventType.MEMBER_REGISTERED,
    recipientIds: staffIds,
    title: 'New membership application',
    message: `${user.name} applied for membership and is waiting for review.`,
    link: { staff: '/admin/members' },
    dedupeKey: `member-registered:${user.id}`,
    triggeredBy: user.id,
  })
}

export const onMembershipRejected = async (userId: string, reason: string) => {
  const appUrl = getRequiredEnv('NEXT_PUBLIC_APP_URL')

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
  })
  if (!user) return

  await sendAccountEmail({
    key: 'membership-rejected',
    to: user.email,
    type: NotificationEventType.MEMBERSHIP_REJECTED,
    recipientId: user.id,
    variables: {
      memberName: user.name,
      reason,
      supportUrl: `${appUrl}/support`,
      reviewUrl: `${appUrl}/membership/review`,
      appUrl,
    },
  })
}

export const onMembershipApproved = async (
  userId: string,
  membershipNumber: string,
  tier: string,
  token: string,
) => {
  const appUrl = getRequiredEnv('NEXT_PUBLIC_APP_URL')

  const passwordUrl = `${appUrl}/set-password?token=${token}`

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
  })
  if (!user) return

  await sendAccountEmail({
    key: 'membership-approved',
    to: user.email,
    type: NotificationEventType.MEMBERSHIP_APPROVED,
    recipientId: user.id,
    variables: {
      memberName: user.name,
      email: user.email,
      membershipNumber,
      tier,
      setPasswordUrl: passwordUrl,
      appUrl,
    },
  })
}
