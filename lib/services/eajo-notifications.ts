/**
 * E-ajo notifications (P4-02). Enqueued inside the e-ajo transactions with
 * `enqueueNotificationsSafely`; they commit with the change and never fail it.
 */
import { Prisma } from '@/generated/prisma/client'
import { AdminPermission, NotificationEventType } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'
import { formatNaira, type DecimalValue } from '@/lib/domain/money'

type Tx = Prisma.TransactionClient

async function groupName(tx: Tx, groupId: string) {
  const g = await tx.eAjoGroup.findUnique({ where: { id: groupId }, select: { title: true } })
  return g?.title ? `"${g.title}"` : 'the e-ajo group'
}

export async function enqueueEAjoApplicationDecided(
  tx: Tx,
  params: { eajoMemberId: string; memberId: string; groupId: string; approved: boolean; reason?: string | null; actorId: string },
) {
  const name = await groupName(tx, params.groupId)
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.EAJO_APPLICATION_DECIDED,
    recipientIds: [params.memberId],
    title: params.approved ? 'E-ajo application approved' : 'E-ajo application not approved',
    message: params.approved
      ? `Your application to join ${name} was approved. Contributions start when the group is activated.`
      : `Your application to join ${name} was not approved.${params.reason ? `\n\nReason: ${params.reason}` : ''} ` +
        "Your guarantor's savings are no longer held for it.",
    link: { member: 'eajo' },
    dedupeKey: `eajo-application-decided:${params.eajoMemberId}`,
    triggeredBy: params.actorId,
  })
}

export async function enqueueEAjoParticipantCancelled(
  tx: Tx,
  params: {
    eajoMemberId: string
    memberId: string
    groupId: string
    reason: string
    refundedToWallet: DecimalValue
    penaltiesDeducted: DecimalValue
    actorId: string
  },
) {
  const name = await groupName(tx, params.groupId)
  const refunded = new Prisma.Decimal(params.refundedToWallet)
  const deducted = new Prisma.Decimal(params.penaltiesDeducted)
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.EAJO_PARTICIPANT_CANCELLED,
    recipientIds: [params.memberId],
    title: 'E-ajo participation cancelled',
    message:
      `Your place in ${name} was cancelled.\n\nReason: ${params.reason}` +
      (refunded.gt(0) ? `\n\n${formatNaira(refunded)} of your contributions was returned to your wallet.` : '') +
      (deducted.gt(0) ? ` ${formatNaira(deducted)} of outstanding penalties was deducted first.` : ''),
    link: { member: refunded.gt(0) ? 'wallet' : 'eajo' },
    dedupeKey: `eajo-cancelled:${params.eajoMemberId}`,
    triggeredBy: params.actorId,
  })
}

/** Payout became eligible: the member, and staff who approve e-ajo payouts. */
export async function enqueueEAjoPayoutEligible(
  tx: Tx,
  params: { payoutId: string; memberId: string; groupId: string; actorId?: string | null },
) {
  const [name, staffIds, member] = await Promise.all([
    groupName(tx, params.groupId),
    getStaffRecipientIds([AdminPermission.EAJO_PAYOUTS_MANAGE], tx),
    tx.user.findUnique({ where: { id: params.memberId }, select: { name: true } }),
  ])
  await enqueueNotificationsSafely(tx, [
    {
      event: NotificationEventType.EAJO_PAYOUT_ELIGIBLE,
      recipientIds: [params.memberId],
      title: 'Your e-ajo payout is due',
      message: `Your payout from ${name} is now due. Staff will approve it and send it to your bank account.`,
      link: { member: 'eajo' },
      dedupeKey: `eajo-payout-eligible:${params.payoutId}`,
      triggeredBy: params.actorId ?? null,
    },
    {
      event: NotificationEventType.EAJO_PAYOUT_ELIGIBLE,
      recipientIds: staffIds,
      title: 'E-ajo payout ready for approval',
      message: `${member?.name ?? 'A member'}'s payout from ${name} is eligible and waiting for approval.`,
      link: { staff: `/admin/eajo/${params.groupId}` },
      dedupeKey: `eajo-payout-eligible:${params.payoutId}`,
      triggeredBy: params.actorId ?? null,
    },
  ])
}

export async function enqueueEAjoPayoutStep(
  tx: Tx,
  params: {
    payoutId: string
    memberId: string
    groupId: string
    step: 'APPROVED' | 'PAID'
    netPayout: DecimalValue
    valueDate?: string
    actorId: string
  },
) {
  const name = await groupName(tx, params.groupId)
  const paid = params.step === 'PAID'
  await enqueueNotificationsSafely(tx, {
    event: paid ? NotificationEventType.EAJO_PAYOUT_PAID : NotificationEventType.EAJO_PAYOUT_APPROVED,
    recipientIds: [params.memberId],
    title: paid ? 'E-ajo payout sent' : 'E-ajo payout approved',
    message: paid
      ? `Your payout of ${formatNaira(params.netPayout)} from ${name} was sent to your bank account` +
        (params.valueDate ? ` on ${params.valueDate}.` : '.') +
        ' Keep paying your remaining contributions on time.'
      : `Your payout of ${formatNaira(params.netPayout)} from ${name} was approved and will be sent to your bank account.`,
    link: { member: 'eajo' },
    dedupeKey: `eajo-payout-${paid ? 'paid' : 'approved'}:${params.payoutId}`,
    triggeredBy: params.actorId,
  })
}
