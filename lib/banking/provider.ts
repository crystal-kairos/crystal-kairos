/**
 * Bank Integration Provider Abstraction (§2.1, P3-02)
 * Defines standard interfaces for Nigerian bank listing, account number resolution,
 * and name-matching heuristics.
 */

import {
  DEFAULT_BANK_NAME_POLICY,
  matchesNamePolicy,
  normalizeNameTokens,
  type BankNameMatchResult,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'

export {
  DEFAULT_BANK_NAME_POLICY,
  matchesNamePolicy,
  normalizeNameTokens,
  type BankNameMatchResult,
  type BankNamePolicy,
}

export interface Bank {
  name: string
  code: string
  slug?: string
  id?: number
  active?: boolean
  country?: string
  currency?: string
  type?: string
}

export interface AccountResolutionResult {
  accountName: string
  accountNumber: string
  bankCode: string
  bankName?: string
}

export interface NameMatchResult {
  isMatch: boolean
  similarityScore: number
  policy?: BankNamePolicy
  matchedTokens?: string[]
  reason?: string
}

export interface IBankProvider {
  listBanks(): Promise<Bank[]>
  resolveAccount(bankCode: string, accountNumber: string): Promise<AccountResolutionResult>
}

/**
 * Policy-aware matcher between a member's registered name and a bank account holder name
 * (§2.1, UF-09). Defaults to `PARTIAL` when no explicit policy is passed.
 */
export function checkNameSimilarity(
  registeredName: string,
  resolvedName: string,
  policy: BankNamePolicy = DEFAULT_BANK_NAME_POLICY,
): NameMatchResult {
  return matchesNamePolicy(registeredName, resolvedName, policy)
}
