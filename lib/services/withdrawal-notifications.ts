/**
 * Wallet-withdrawal notifications (P4-02). Enqueued in the withdrawal transactions with
 * `enqueueNotificationsSafely`. Account numbers are always masked.
 */
import { Prisma } from '@/generated/prisma/client'
import { AdminPermission, NotificationEventType } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import { getStaffRecipientIds } from '@/features/notification/recipients'
import { formatNaira } from '@/lib/domain/money'
import { maskAccountNumber } from '@/lib/domain/profile-change'

type Tx = Prisma.TransactionClient

interface WithdrawalRef {
  id: string
  withdrawalNumber: string
  memberId: string
  amount: Prisma.Decimal
  bankName: string
  accountNumber: string
}

function dest(w: WithdrawalRef) {
  return `${w.bankName} ${maskAccountNumber(w.accountNumber)}`
}

export type WithdrawalNoticeStep = 'REQUESTED' | 'APPROVED' | 'PAID' | 'REJECTED' | 'FAILED'

export async function enqueueWalletWithdrawalNotice(
  tx: Tx,
  w: WithdrawalRef,
  step: WithdrawalNoticeStep,
  extra: { actorId?: string | null; reason?: string; bankReference?: string; valueDate?: string } = {},
) {
  const amount = formatNaira(w.amount)
  const link = { member: 'wallet' }
  if (step === 'REQUESTED') {
    const [staffIds, member] = await Promise.all([
      getStaffRecipientIds([AdminPermission.WALLET_WITHDRAWALS_REVIEW], tx),
      tx.user.findUnique({ where: { id: w.memberId }, select: { name: true } }),
    ])
    await enqueueNotificationsSafely(tx, [
      {
        event: NotificationEventType.WALLET_WITHDRAWAL_REQUESTED,
        recipientIds: [w.memberId],
        title: 'Withdrawal request received',
        message: `We received your request ${w.withdrawalNumber} to withdraw ${amount} to ${dest(w)}. The amount is held in your wallet until staff review it.`,
        link,
        dedupeKey: `wallet-withdrawal:${w.id}:requested`,
        triggeredBy: w.memberId,
      },
      {
        event: NotificationEventType.WALLET_WITHDRAWAL_REQUESTED,
        recipientIds: staffIds,
        title: `Wallet withdrawal ${w.withdrawalNumber}`,
        message: `${member?.name ?? 'A member'} asked to withdraw ${amount} from their wallet. It is waiting for review.`,
        link: { staff: '/admin/wallet-withdrawals' },
        dedupeKey: `wallet-withdrawal:${w.id}:requested`,
        triggeredBy: w.memberId,
      },
    ])
    return
  }

  const byStep = {
    APPROVED: {
      event: NotificationEventType.WALLET_WITHDRAWAL_APPROVED,
      title: 'Withdrawal approved',
      message: `Your withdrawal ${w.withdrawalNumber} of ${amount} was approved and will be sent to ${dest(w)}.`,
    },
    PAID: {
      event: NotificationEventType.WALLET_WITHDRAWAL_PAID,
      title: 'Withdrawal paid',
      message:
        `${amount} was sent to ${dest(w)}` +
        (extra.valueDate ? ` on ${extra.valueDate}` : '') +
        (extra.bankReference ? ` (bank reference ${extra.bankReference})` : '') +
        `. Request ${w.withdrawalNumber} is complete.`,
    },
    REJECTED: {
      event: NotificationEventType.WALLET_WITHDRAWAL_REJECTED,
      title: 'Withdrawal not approved',
      message:
        `Your withdrawal ${w.withdrawalNumber} of ${amount} was not approved.\n\nReason: ${extra.reason ?? 'not given'}\n\n` +
        'The amount is available in your wallet again.',
    },
    FAILED: {
      event: NotificationEventType.WALLET_WITHDRAWAL_REJECTED,
      title: 'Withdrawal transfer failed',
      message:
        `The transfer for your withdrawal ${w.withdrawalNumber} of ${amount} to ${dest(w)} failed.\n\n` +
        `Reason: ${extra.reason ?? 'not given'}\n\nThe amount is available in your wallet again. Check your bank details and request again.`,
    },
  }[step]

  await enqueueNotificationsSafely(tx, {
    ...byStep,
    recipientIds: [w.memberId],
    link,
    dedupeKey: `wallet-withdrawal:${w.id}:${step.toLowerCase()}`,
    triggeredBy: extra.actorId ?? null,
  })
}
