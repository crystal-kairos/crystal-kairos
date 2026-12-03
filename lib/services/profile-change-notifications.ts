/**
 * Profile-change notifications (P4-02): new request → staff with PROFILE_CHANGES_REVIEW (in-app);
 * decision → the member. Enqueued inside the request/decision transaction.
 */
import { Prisma } from '@/generated/prisma/client'
import { AdminPermission, NotificationEventType, ProfileChangeType } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'

type Tx = Prisma.TransactionClient

const CHANGE_LABEL: Record<ProfileChangeType, string> = {
  BANK_DETAILS: 'bank account details',
  PRIMARY_BANK: 'primary bank account',
  NEXT_OF_KIN: 'next of kin',
}

export async function enqueueProfileChangeRequested(
  tx: Tx,
  params: { requestId: string; memberId: string; changeType: ProfileChangeType },
) {
  const staffIds = await getStaffRecipientIds([AdminPermission.PROFILE_CHANGES_REVIEW], tx)
  const member = await tx.user.findUnique({ where: { id: params.memberId }, select: { name: true } })
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PROFILE_CHANGE_REQUESTED,
    recipientIds: staffIds,
    title: 'Profile change to review',
    message: `${member?.name ?? 'A member'} asked to change their ${CHANGE_LABEL[params.changeType]}.`,
    link: { staff: '/admin/profile-changes' },
    dedupeKey: `profile-change-requested:${params.requestId}`,
    triggeredBy: params.memberId,
  })
}

export async function enqueueProfileChangeDecided(
  tx: Tx,
  params: {
    requestId: string
    memberId: string
    changeType: ProfileChangeType
    approved: boolean
    rejectionReason?: string | null
    actorId: string
  },
) {
  const what = CHANGE_LABEL[params.changeType]
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PROFILE_CHANGE_DECIDED,
    recipientIds: [params.memberId],
    title: params.approved ? 'Profile change approved' : 'Profile change not approved',
    message: params.approved
      ? `Your request to change your ${what} was approved and is now on your profile.`
      : `Your request to change your ${what} was not approved.\n\nReason: ${params.rejectionReason ?? 'not given'}`,
    link: { member: 'profile' },
    dedupeKey: `profile-change-decided:${params.requestId}`,
    triggeredBy: params.actorId,
  })
}
