/**
 * Payment and receipt notifications (P4-02). Builders are called inside the payment service's
 * transactions through `enqueueNotificationsSafely`, so the outbox rows commit with the change and
 * a notification problem never fails the payment.
 */
import { Prisma } from '@/generated/prisma/client'
import type { NotificationInput } from '@/features/notification/types'
import { AdminPermission, AllocationTargetType, NotificationEventType } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'
import { formatNaira } from '@/lib/domain/money'
import { formatDateOnly } from '@/lib/domain/dates'
import { REVIEW_PERMISSION_BY_TARGET } from '@/lib/services/payment-review.service'

type Tx = Prisma.TransactionClient

interface TargetRef {
  targetType: AllocationTargetType
  targetId: string
}

/** Member-dashboard sub-path for the first product a payment touched. */
export function memberPathForTargets(targets: ReadonlyArray<TargetRef>): string {
  const t = targets[0]
  if (!t) return ''
  switch (t.targetType) {
    case AllocationTargetType.SAVINGS:
      return `savings/${t.targetId}`
    case AllocationTargetType.LOAN:
    case AllocationTargetType.FEE:
      return 'loans'
    case AllocationTargetType.EAJO:
      return 'eajo'
    case AllocationTargetType.WALLET:
      return 'wallet'
    default:
      return ''
  }
}

const SHIELDED_TARGETS: AllocationTargetType[] = [
  AllocationTargetType.LOAN,
  AllocationTargetType.EAJO,
  AllocationTargetType.SAVINGS,
]

function money(value: Prisma.Decimal | number | string) {
  return formatNaira(new Prisma.Decimal(value))
}

/** New receipt: staff who may review it (in-app) and the member's review-shield notice. */
export async function enqueueReceiptSubmitted(
  tx: Tx,
  submission: {
    id: string
    submissionNumber: string
    memberId: string
    claimedAmount: Prisma.Decimal | number
    paidOn: Date
    targets: ReadonlyArray<TargetRef>
  },
) {
  const permissions = new Set<AdminPermission>([AdminPermission.TRANSACTIONS_REVIEW])
  for (const t of submission.targets) permissions.add(REVIEW_PERMISSION_BY_TARGET[t.targetType])
  const staffIds = await getStaffRecipientIds([...permissions], tx)
  const member = await tx.user.findUnique({ where: { id: submission.memberId }, select: { name: true } })

  const inputs: NotificationInput[] = [
    {
      event: NotificationEventType.RECEIPT_SUBMITTED,
      recipientIds: staffIds,
      title: `New receipt ${submission.submissionNumber}`,
      message:
        `${member?.name ?? 'A member'} uploaded a receipt for ${money(submission.claimedAmount)} ` +
        `(paid on ${formatDateOnly(submission.paidOn)}). It is waiting for review.`,
      link: { staff: '/admin/verification' },
      dedupeKey: `receipt-submitted:${submission.id}`,
      triggeredBy: submission.memberId,
    },
  ]
  if (submission.targets.some((t) => SHIELDED_TARGETS.includes(t.targetType))) {
    inputs.push({
      event: NotificationEventType.REVIEW_SHIELD_APPLIED,
      recipientIds: [submission.memberId],
      title: 'Receipt under review',
      message:
        `We received your receipt ${submission.submissionNumber} for ${money(submission.claimedAmount)}. ` +
        `While it is under review, no late penalty or interest forfeiture is charged for the payment it covers ` +
        `from ${formatDateOnly(submission.paidOn)}. You will hear from us when it has been checked.`,
      link: { member: memberPathForTargets(submission.targets) },
      dedupeKey: `review-shield-applied:${submission.id}`,
      triggeredBy: submission.memberId,
    })
  }
  await enqueueNotificationsSafely(tx, inputs)
}

export async function enqueuePaymentConfirmed(
  tx: Tx,
  params: {
    submissionId: string
    submissionNumber: string
    memberId: string
    paymentNumber: string
    confirmedAmount: Prisma.Decimal | number
    claimedAmount: Prisma.Decimal | number
    valueDate: Date
    paidOn: Date
    excessToWallet?: Prisma.Decimal | number | string | null
    targets: ReadonlyArray<TargetRef>
    reviewerId: string
  },
) {
  const parts = [
    `Your receipt ${params.submissionNumber} was confirmed as payment ${params.paymentNumber} ` +
      `for ${money(params.confirmedAmount)}, dated ${formatDateOnly(params.valueDate)}.`,
  ]
  if (!new Prisma.Decimal(params.confirmedAmount).eq(new Prisma.Decimal(params.claimedAmount))) {
    parts.push(`You claimed ${money(params.claimedAmount)}; the amount confirmed is what reached the society's account.`)
  }
  if (formatDateOnly(params.valueDate) !== formatDateOnly(params.paidOn)) {
    parts.push(
      `The payment date was set to ${formatDateOnly(params.valueDate)} instead of ${formatDateOnly(params.paidOn)}, ` +
        'the date the money reached the society. Lateness is worked out from that date.',
    )
  }
  if (params.excessToWallet && new Prisma.Decimal(params.excessToWallet).gt(0)) {
    parts.push(`${money(params.excessToWallet)} more than was due went to your wallet.`)
  }
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PAYMENT_CONFIRMED,
    recipientIds: [params.memberId],
    title: 'Payment confirmed',
    message: parts.join(' '),
    link: { member: memberPathForTargets(params.targets) },
    dedupeKey: `payment-confirmed:${params.submissionId}`,
    triggeredBy: params.reviewerId,
  })
}

export async function enqueuePaymentRejected(
  tx: Tx,
  params: {
    submissionId: string
    submissionNumber: string
    memberId: string
    claimedAmount: Prisma.Decimal | number
    rejectionReason: string
    targets: ReadonlyArray<TargetRef>
    reviewerId: string
  },
) {
  const shielded = params.targets.some((t) => SHIELDED_TARGETS.includes(t.targetType))
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PAYMENT_REJECTED,
    recipientIds: [params.memberId],
    title: 'Receipt not accepted',
    message:
      `Your receipt ${params.submissionNumber} for ${money(params.claimedAmount)} was not accepted.\n\n` +
      `Reason: ${params.rejectionReason}\n\n` +
      (shielded
        ? 'The pause on late penalties that this receipt gave has ended (review shield lifted). '
        : '') +
      'Please upload a corrected receipt if you made this payment.',
    link: { member: memberPathForTargets(params.targets) },
    dedupeKey: `payment-rejected:${params.submissionId}`,
    triggeredBy: params.reviewerId,
  })
}

export async function enqueuePaymentValueDateChanged(
  tx: Tx,
  params: {
    paymentId: string
    paymentNumber: string
    memberId: string
    oldDate: string
    newDate: string
    reason: string
    targets: ReadonlyArray<TargetRef>
    actorId: string
  },
) {
  await enqueueNotificationsSafely(tx, {
    event: NotificationEventType.PAYMENT_VALUE_DATE_CHANGED,
    recipientIds: [params.memberId],
    title: 'Payment date corrected',
    message:
      `The date of your payment ${params.paymentNumber} was corrected from ${params.oldDate} to ${params.newDate}.\n\n` +
      `Reason: ${params.reason}\n\nLate penalties and interest were recalculated from the corrected date.`,
    link: { member: memberPathForTargets(params.targets) },
    dedupeKey: `payment-value-date:${params.paymentId}:${params.newDate}`,
    triggeredBy: params.actorId,
  })
}
