import { AppError } from '@/lib/errors/app-error'
import { bankProvider } from '@/lib/banking/paystack.provider'
import type { Bank } from '@/lib/banking/provider'
import { consumeRateLimit, type RateLimitRule } from '@/lib/services/rate-limit.service'

/**
 * Bank-account lookup for registration (UF-02). People who register have no session, so the
 * signed-in `resolveAccountNameAction` cannot serve them. This path:
 * - only accepts a bank code from the bank list,
 * - is rate-limited per client IP and per email (`rate_limit_counters`),
 * - returns only the account name to the browser.
 *
 * `register` calls `resolveRegistrationAccount` again and stores the name the bank returns; the
 * browser's account name is never trusted. No name-match rule applies here yet (UF-09 adds one).
 */

export const REGISTRATION_RESOLVE_LIMITS = {
  perIp: { scope: 'registration-resolve:ip', limit: 20, windowSeconds: 60 * 60 },
  perEmail: { scope: 'registration-resolve:email', limit: 10, windowSeconds: 60 * 60 },
} satisfies Record<string, RateLimitRule>

export interface RegistrationAccount {
  bankCode: string
  bankName: string
  accountNumber: string
  accountName: string
}

/** The bank with this code from the bank list; refuses names and unknown codes. */
export async function findListedBank(bankCode: string): Promise<Bank> {
  const code = bankCode?.trim()
  if (!code) throw new AppError('BAD_REQUEST', 'Please select your bank.')
  const banks = await bankProvider.listBanks()
  const bank = banks.find((b) => b.code === code)
  if (!bank) throw new AppError('BAD_REQUEST', 'Please select a valid bank from the list.')
  return bank
}

function minutes(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60))
  return m === 1 ? '1 minute' : `${m} minutes`
}

/** Checks the per-IP and per-email limits for one lookup; throws `RATE_LIMITED` when exceeded. */
export async function assertRegistrationLookupAllowed(params: {
  email: string
  clientIp: string
  now?: Date
}): Promise<void> {
  const ip = await consumeRateLimit(REGISTRATION_RESOLVE_LIMITS.perIp, params.clientIp, {
    now: params.now,
  })
  const email = await consumeRateLimit(REGISTRATION_RESOLVE_LIMITS.perEmail, params.email, {
    now: params.now,
  })
  const blocked = [ip, email].filter((r) => !r.allowed)
  if (blocked.length > 0) {
    const wait = Math.max(...blocked.map((r) => r.retryAfterSeconds))
    throw new AppError(
      'RATE_LIMITED',
      `Too many account lookups. Please wait ${minutes(wait)} and try again.`,
      { statusCode: 429 },
    )
  }
}

/** Rate-limited, server-side resolution of a registrant's bank account. */
export async function resolveRegistrationAccount(params: {
  bankCode: string
  accountNumber: string
  email: string
  clientIp: string
  now?: Date
}): Promise<RegistrationAccount> {
  const accountNumber = params.accountNumber?.trim() ?? ''
  if (!/^\d{10}$/.test(accountNumber)) {
    throw new AppError('BAD_REQUEST', 'Account number must be 10 digits.')
  }
  const bank = await findListedBank(params.bankCode)
  await assertRegistrationLookupAllowed({
    email: params.email,
    clientIp: params.clientIp,
    now: params.now,
  })
  const resolved = await bankProvider.resolveAccount(bank.code, accountNumber)
  return {
    bankCode: bank.code,
    bankName: bank.name,
    accountNumber,
    accountName: resolved.accountName.trim(),
  }
}
