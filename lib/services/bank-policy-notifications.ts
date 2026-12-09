import type { Prisma } from '@/generated/prisma/client'
import { NotificationEventType, UserRole } from '@/generated/prisma/enums'
import { enqueueNotifications } from '@/features/notification/notification.service'
import {
  BANK_NAME_POLICY_LABELS,
  evaluateBankAccountNamePolicy,
  isBankNamePolicyTighter,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'

/**
 * Finds active members whose primary bank account fails `policy` (and has no staff override)
 * and enqueues a one-time in-app + email `BANK_POLICY_CHANGED` notification (UF-09).
 *
 * Called inside the same transaction as `setSocietySettingInTx` when the owner tightens
 * `bankNamePolicy`. Uses `dedupeKey = bank-policy-changed:<nextPolicy>` so each affected
 * member is notified once per policy level.
 */
export async function notifyMembersAffectedByBankPolicyTightening(
  tx: Prisma.TransactionClient,
  params: {
    previousPolicy: BankNamePolicy
    nextPolicy: BankNamePolicy
    actorId: string
  },
): Promise<string[]> {
  if (!isBankNamePolicyTighter(params.previousPolicy, params.nextPolicy)) {
    return []
  }

  const membersWithPrimary = await tx.user.findMany({
    where: {
      role: UserRole.USER,
      isActive: true,
      bankAccounts: {
        some: {
          isPrimary: true,
          nameCheckOverrideAt: null,
        },
      },
    },
    select: {
      id: true,
      name: true,
      bankAccounts: {
        where: { isPrimary: true },
        select: {
          id: true,
          accountName: true,
          nameCheckOverrideAt: true,
        },
        take: 1,
      },
    },
  })

  const affectedIds: string[] = []
  for (const member of membersWithPrimary) {
    const primary = member.bankAccounts[0]
    if (!primary) continue
    const check = evaluateBankAccountNamePolicy(member.name, primary, params.nextPolicy)
    if (!check.compliant) {
      affectedIds.push(member.id)
    }
  }

  if (affectedIds.length === 0) {
    return []
  }

  const nextLabel = BANK_NAME_POLICY_LABELS[params.nextPolicy]
  await enqueueNotifications(tx, {
    event: NotificationEventType.BANK_POLICY_CHANGED,
    recipientIds: affectedIds,
    triggeredBy: params.actorId,
    title: 'Action required: update your primary bank account',
    message:
      `The cooperative updated its bank account name-matching rule to ${nextLabel}. ` +
      'Your current primary bank account name no longer matches your registered name under this rule. ' +
      'Update your bank account or make a matching account primary to continue using products and requesting payouts.',
    link: { member: 'banks' },
    dedupeKey: `bank-policy-changed:${params.nextPolicy}`,
  })

  return affectedIds
}
