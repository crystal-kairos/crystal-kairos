import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { NotificationEventType, UserRole } from '@/generated/prisma/enums'
import { enqueueNotificationsSafely } from '@/features/notification/notification.service'
import type { NotificationInput } from '@/features/notification/types'
import {
  BANK_NAME_POLICY_LABELS,
  evaluateBankAccountNamePolicy,
  isBankNamePolicyTighter,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'

type Db = Prisma.TransactionClient | typeof prisma

export interface MemberFailingBankNamePolicy {
  memberId: string
  bankAccountId: string
}

/**
 * Active members whose primary bank account fails `policy` and carries no staff override
 * (UF-09). These members are blocked from products and payouts until they make a matching
 * account primary or staff record an override.
 */
export async function findMembersFailingBankNamePolicy(
  db: Db,
  policy: BankNamePolicy,
  options: { memberIds?: string[] } = {},
): Promise<MemberFailingBankNamePolicy[]> {
  if (policy === 'RELAXED') return []

  const members = await db.user.findMany({
    where: {
      role: UserRole.USER,
      isActive: true,
      ...(options.memberIds ? { id: { in: options.memberIds } } : {}),
      bankAccounts: { some: { isPrimary: true, nameCheckOverrideAt: null } },
    },
    select: {
      id: true,
      name: true,
      bankAccounts: {
        where: { isPrimary: true },
        select: { id: true, accountName: true, nameCheckOverrideAt: true },
        take: 1,
      },
    },
    orderBy: { id: 'asc' },
  })

  const failing: MemberFailingBankNamePolicy[] = []
  for (const member of members) {
    const primary = member.bankAccounts[0]
    if (!primary) continue
    if (!evaluateBankAccountNamePolicy(member.name, primary, policy).compliant) {
      failing.push({ memberId: member.id, bankAccountId: primary.id })
    }
  }
  return failing
}

/**
 * One notice per primary account and policy level: a member is told once about a given
 * account under a given policy, whether the notice came from the owner tightening the
 * policy or from the daily compliance job.
 */
export function bankNamePolicyDedupeKey(policy: BankNamePolicy, bankAccountId: string): string {
  return `bank-name-policy:${policy}:${bankAccountId}`
}

const ACTION_SENTENCE =
  'Update your bank account or make a matching account primary to continue using products and requesting payouts.'

function buildNotices(
  failing: MemberFailingBankNamePolicy[],
  policy: BankNamePolicy,
  message: string,
  triggeredBy: string | null,
): NotificationInput[] {
  return failing.map((f) => ({
    event: NotificationEventType.BANK_POLICY_CHANGED,
    recipientIds: [f.memberId],
    triggeredBy,
    title: 'Action required: update your primary bank account',
    message,
    link: { member: 'banks' },
    dedupeKey: bankNamePolicyDedupeKey(policy, f.bankAccountId),
  }))
}

/**
 * Called inside the settings transaction when the owner tightens `bankNamePolicy`: enqueues an
 * in-app + email `BANK_POLICY_CHANGED` notice for every affected member. Uses
 * `enqueueNotificationsSafely`, so a notification problem never rolls back the setting change.
 * Returns the affected member ids.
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

  const failing = await findMembersFailingBankNamePolicy(tx, params.nextPolicy)
  if (failing.length === 0) return []

  const nextLabel = BANK_NAME_POLICY_LABELS[params.nextPolicy]
  const message =
    `The cooperative updated its bank account name-matching rule to ${nextLabel}. ` +
    'Your current primary bank account name no longer matches your registered name under this rule. ' +
    ACTION_SENTENCE
  await enqueueNotificationsSafely(
    tx,
    buildNotices(failing, params.nextPolicy, message, params.actorId),
  )

  return failing.map((f) => f.memberId)
}

/**
 * Notifies members whose primary account fails the current policy and who were not yet told
 * about that account under that policy (daily job `bank-name-policy-compliance`). This covers
 * accounts that were accepted before UF-09 (older, looser matching; registration accounts that
 * were never name-checked; staff-added accounts without an override) and are blocked as soon as
 * UF-09 is deployed. Idempotent through the per-account dedupe key.
 */
export async function notifyMembersFailingCurrentBankNamePolicy(
  db: Db,
  policy: BankNamePolicy,
  options: { memberIds?: string[] } = {},
): Promise<{ failing: number; notified: number }> {
  const failing = await findMembersFailingBankNamePolicy(db, policy, options)
  if (failing.length === 0) return { failing: 0, notified: 0 }

  const alreadyTold = new Set(
    (
      await db.notification.findMany({
        where: {
          type: NotificationEventType.BANK_POLICY_CHANGED,
          dedupeKey: { in: failing.map((f) => bankNamePolicyDedupeKey(policy, f.bankAccountId)) },
        },
        select: { recipientId: true },
      })
    ).map((n) => n.recipientId),
  )
  const toNotify = failing.filter((f) => !alreadyTold.has(f.memberId))
  if (toNotify.length === 0) return { failing: failing.length, notified: 0 }

  const label = BANK_NAME_POLICY_LABELS[policy]
  const message =
    `Your primary bank account name does not match your registered name under the cooperative’s ` +
    `bank account name-matching rule (${label}). ` +
    ACTION_SENTENCE
  await enqueueNotificationsSafely(db, buildNotices(toNotify, policy, message, null))

  return { failing: failing.length, notified: toNotify.length }
}
