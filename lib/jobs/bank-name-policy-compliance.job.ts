/**
 * Bank name-policy compliance notices (UF-09 review). Members whose primary bank account fails the
 * current `bankNamePolicy` (and has no staff override) are blocked from products and payouts. The
 * owner tightening the policy notifies them at once; this job catches the rest — accounts accepted
 * before UF-09 under the older, looser matching, registration accounts that were never name-checked,
 * and staff-added accounts without an override — and tells each member once per account and policy
 * (`BANK_POLICY_CHANGED`, in-app + email). Moves no money. Idempotent: re-running notifies nobody new.
 */
import { prisma } from '@/lib/prisma'
import { normaliseBankNamePolicy } from '@/lib/domain/bank-name-policy'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { notifyMembersFailingCurrentBankNamePolicy } from '@/lib/services/bank-policy-notifications'

export interface BankNamePolicyComplianceJobOptions {
  db?: typeof prisma
  /** Restrict to these members (tests only). */
  memberIds?: string[]
}

export async function runBankNamePolicyComplianceJob(options: BankNamePolicyComplianceJobOptions = {}) {
  const db = options.db ?? prisma
  const policy = normaliseBankNamePolicy(await getSocietySetting('bankNamePolicy'))
  const result = await notifyMembersFailingCurrentBankNamePolicy(db, policy, { memberIds: options.memberIds })
  return { policy, ...result }
}
