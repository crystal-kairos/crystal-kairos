'use server'

import * as z from 'zod'
import { getRequestClientIp } from '@/lib/authz/client-ip'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { resolveRegistrationAccount } from '@/lib/services/registration-bank.service'
import {
  matchesNamePolicy,
  normaliseBankNamePolicy,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import { getSocietySetting } from '@/lib/services/society-settings.service'

const lookupSchema = z.object({
  bankCode: z.string().trim().min(1, 'Please select your bank.'),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Account number must be 10 digits.'),
  email: z.email('Enter your email address on the first step before looking up your account.'),
  memberName: z.string().trim().max(200).optional(),
})

export interface RegistrationNameMatchPreview {
  isMatch: boolean
  policy: BankNamePolicy
  reason?: string
}

/**
 * Public account-name lookup for the registration form (UF-02 / UF-09). No session is required;
 * the lookup is rate-limited per IP and per email and returns only the account name (plus an
 * optional name-policy match preview when `memberName` is supplied). `register` resolves the
 * account and enforces `bankNamePolicy` again on the server.
 */
export const resolveRegistrationAccountNameAction = async (input: {
  bankCode: string
  accountNumber: string
  email: string
  memberName?: string
}) => {
  try {
    const parsed = lookupSchema.parse(input)
    const clientIp = await getRequestClientIp()
    const account = await resolveRegistrationAccount({
      bankCode: parsed.bankCode,
      accountNumber: parsed.accountNumber,
      email: parsed.email.trim().toLowerCase(),
      clientIp,
    })
    if (parsed.memberName) {
      const policy = normaliseBankNamePolicy(await getSocietySetting('bankNamePolicy'))
      const match = matchesNamePolicy(parsed.memberName, account.accountName, policy)
      const nameMatch: RegistrationNameMatchPreview = {
        isMatch: match.isMatch,
        policy: match.policy,
        ...(match.reason ? { reason: match.reason } : {}),
      }
      return {
        success: true as const,
        accountName: account.accountName,
        nameMatch,
      }
    }
    return { success: true as const, accountName: account.accountName }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'resolveRegistrationAccountNameAction',
      fallbackMessage: 'We could not look up this account. Please check the details and try again.',
    })
    return {
      success: false as const,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
