import { AppError } from '@/lib/errors/app-error'
import { bankProvider } from '@/lib/banking/paystack.provider'
import { consumeRateLimit, type RateLimitRule } from '@/lib/services/rate-limit.service'
import { findListedBank } from '@/lib/services/registration-bank.service'
import { nextOfKinNameSharesToken } from '@/lib/domain/next-of-kin'

/**
 * Next-of-kin bank-account resolution (UF-13). The browser sends only a bank code from the bank
 * list and a 10-digit number; the bank's account name is what gets stored. No name-match policy
 * applies (the account belongs to the next of kin, not the member); the result says whether the
 * name shares a name with the next of kin so callers can warn (OQ-41).
 *
 * Registration uses `resolveRegistrationAccount` (public, rate-limited per IP and email) and then
 * `nextOfKinNameSharesToken`; signed-in callers use `resolveNextOfKinAccount`.
 */

/** Lookups a signed-in user may make for next-of-kin accounts (the profile form). */
export const NEXT_OF_KIN_RESOLVE_LIMIT = {
  scope: 'next-of-kin-resolve:user',
  limit: 30,
  windowSeconds: 60 * 60,
} satisfies RateLimitRule

export interface NextOfKinAccount {
  bankCode: string
  bankName: string
  accountNumber: string
  accountName: string
  /** `false` when the account name shares no name with the next of kin (warn only). */
  nameSharesToken: boolean
}

/** Validates a 10-digit account number; throws `BAD_REQUEST` otherwise. */
export function requireTenDigitAccountNumber(accountNumber: string | null | undefined): string {
  const clean = accountNumber?.trim() ?? ''
  if (!/^\d{10}$/.test(clean)) {
    throw new AppError('BAD_REQUEST', 'Account number must be 10 digits.')
  }
  return clean
}

/** Resolves a next-of-kin account with the bank (no rate limit: callers apply their own). */
export async function resolveNextOfKinAccount(params: {
  bankCode: string
  accountNumber: string
  nextOfKinName?: string | null
}): Promise<NextOfKinAccount> {
  const accountNumber = requireTenDigitAccountNumber(params.accountNumber)
  const bank = await findListedBank(params.bankCode)
  const resolved = await bankProvider.resolveAccount(bank.code, accountNumber)
  const accountName = resolved.accountName.trim()
  if (!accountName) {
    throw new AppError('EXTERNAL_SERVICE_ERROR', 'The bank returned no account name. Check the details.')
  }
  return {
    bankCode: bank.code,
    bankName: bank.name,
    accountNumber,
    accountName,
    nameSharesToken: nextOfKinNameSharesToken(params.nextOfKinName, accountName),
  }
}

/** Checks the signed-in user's lookup limit; throws `RATE_LIMITED` when exceeded. */
export async function assertNextOfKinLookupAllowed(userId: string, now?: Date): Promise<void> {
  const result = await consumeRateLimit(NEXT_OF_KIN_RESOLVE_LIMIT, userId, { now })
  if (!result.allowed) {
    const minutes = Math.max(1, Math.ceil(result.retryAfterSeconds / 60))
    throw new AppError(
      'RATE_LIMITED',
      `Too many account lookups. Please wait ${minutes === 1 ? '1 minute' : `${minutes} minutes`} and try again.`,
      { statusCode: 429 },
    )
  }
}
