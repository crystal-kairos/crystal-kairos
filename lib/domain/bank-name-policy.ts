/**
 * Bank account name-match policy (UF-09). Pure and client-safe.
 *
 * Owner decisions (2026-12-08):
 * - Configurable policy: `STRICT` | `PARTIAL` | `RELAXED` (default `PARTIAL`).
 * - Titles are ignored (single constant list below).
 * - Single-letter initials ("T", "T.") do not count as matching names.
 * - STRICT: the same set of name tokens in any order (at least 2 tokens).
 * - PARTIAL: at least 2 distinct name tokens in common in any order (works both ways:
 *   2-name member vs 3-name account, and 3-name member vs 2-name account). One token
 *   in common is rejected, and so is a member who has only one name.
 * - RELAXED: any resolved account name is accepted (still stored and shown to staff).
 * - Staff override: requires a written reason of at least 10 characters and step-up.
 */

import { AdminPermission } from '@/generated/prisma/enums'

export const BANK_NAME_POLICIES = ['STRICT', 'PARTIAL', 'RELAXED'] as const

export type BankNamePolicy = (typeof BANK_NAME_POLICIES)[number]

export const DEFAULT_BANK_NAME_POLICY: BankNamePolicy = 'PARTIAL'

export const MIN_NAME_OVERRIDE_REASON_LENGTH = 10
export const MAX_NAME_OVERRIDE_REASON_LENGTH = 500

/** Staff who may accept a bank account that fails the policy (any one of these; the OWNER always may). */
export const BANK_NAME_OVERRIDE_PERMISSIONS = [
  AdminPermission.PROFILE_CHANGES_REVIEW,
  AdminPermission.MEMBERS_APPROVE,
] as const

export const BANK_NAME_POLICY_LABELS: Record<BankNamePolicy, string> = {
  STRICT: 'Strict',
  PARTIAL: 'Partial',
  RELAXED: 'Relaxed',
}

const POLICY_STRICTNESS_RANK: Record<BankNamePolicy, number> = {
  RELAXED: 0,
  PARTIAL: 1,
  STRICT: 2,
}

/**
 * Honorific, professional, religious and traditional titles stripped before comparing
 * a member's registered name with a bank-resolved account name.
 */
export const IGNORED_NAME_TITLES: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'miss',
  'ms',
  'dr',
  'prof',
  'professor',
  'engr',
  'engineer',
  'chief',
  'alhaji',
  'alhaja',
  'hajia',
  'hajiya',
  'pastor',
  'rev',
  'reverend',
  'barr',
  'barrister',
  'oba',
  'otunba',
  'arc',
  'architect',
])

export function isValidBankNamePolicy(value: unknown): value is BankNamePolicy {
  return (
    typeof value === 'string' &&
    (BANK_NAME_POLICIES as readonly string[]).includes(value)
  )
}

export function normaliseBankNamePolicy(value: unknown): BankNamePolicy {
  return isValidBankNamePolicy(value) ? value : DEFAULT_BANK_NAME_POLICY
}

/**
 * True when moving from `previous` to `next` tightens the bank name-match rule
 * (RELAXED -> PARTIAL, RELAXED -> STRICT, or PARTIAL -> STRICT).
 */
export function isBankNamePolicyTighter(
  previous: BankNamePolicy,
  next: BankNamePolicy,
): boolean {
  return POLICY_STRICTNESS_RANK[next] > POLICY_STRICTNESS_RANK[previous]
}

/**
 * Normalises a personal or bank account name into comparable tokens:
 * - Strips diacritics and lowercases
 * - Replaces punctuation with spaces and collapses whitespace
 * - Drops single-character tokens (initials such as "T" or "T.")
 * - Drops titles listed in `IGNORED_NAME_TITLES`
 */
export function normalizeNameTokens(name: string): string[] {
  if (!name) return []

  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1 && !IGNORED_NAME_TITLES.has(token))
}

export interface BankNameMatchResult {
  isMatch: boolean
  policy: BankNamePolicy
  similarityScore: number
  matchedTokens: string[]
  reason?: string
}

/**
 * Evaluates whether a bank-resolved account name matches a member's registered name
 * under the specified `BankNamePolicy`.
 */
export function matchesNamePolicy(
  memberName: string,
  resolvedName: string,
  policy: BankNamePolicy = DEFAULT_BANK_NAME_POLICY,
): BankNameMatchResult {
  const memberTokens = normalizeNameTokens(memberName)
  const resolvedTokens = normalizeNameTokens(resolvedName)

  const memberSet = new Set(memberTokens)
  const resolvedSet = new Set(resolvedTokens)
  const matchedTokens = [...memberSet].filter((token) => resolvedSet.has(token))
  const totalUnique = new Set([...memberSet, ...resolvedSet]).size
  const similarityScore =
    totalUnique === 0 ? 0 : Math.round((matchedTokens.length / totalUnique) * 100) / 100

  if (policy === 'RELAXED') {
    return {
      isMatch: true,
      policy,
      similarityScore,
      matchedTokens,
    }
  }

  if (memberSet.size === 0 || resolvedSet.size === 0) {
    return {
      isMatch: false,
      policy,
      similarityScore: 0,
      matchedTokens: [],
      reason: 'One or both names could not be evaluated.',
    }
  }

  if (memberSet.size < 2) {
    return {
      isMatch: false,
      policy,
      similarityScore,
      matchedTokens,
      reason: `Registered name "${memberName}" must have at least two full names (excluding titles and initials) to match account name "${resolvedName}".`,
    }
  }

  if (policy === 'STRICT') {
    const isExactSet =
      memberSet.size === resolvedSet.size && matchedTokens.length === memberSet.size

    if (!isExactSet) {
      return {
        isMatch: false,
        policy,
        similarityScore,
        matchedTokens,
        reason: `Account name "${resolvedName}" does not closely match registered name "${memberName}" under the strict name-match policy (all name tokens must match).`,
      }
    }

    return {
      isMatch: true,
      policy,
      similarityScore,
      matchedTokens,
    }
  }

  // PARTIAL: at least 2 distinct tokens in common, in any order.
  if (matchedTokens.length < 2) {
    return {
      isMatch: false,
      policy,
      similarityScore,
      matchedTokens,
      reason: `Account name "${resolvedName}" does not closely match registered name "${memberName}" (at least two names must match).`,
    }
  }

  return {
    isMatch: true,
    policy,
    similarityScore,
    matchedTokens,
  }
}

export interface BankAccountPolicySubject {
  accountName: string
  nameCheckOverrideAt?: Date | string | null
}

export interface BankAccountPolicyEvaluation extends BankNameMatchResult {
  /** True when staff explicitly recorded a name-policy override on this account. */
  overridden: boolean
  /** True when the account passes the policy or carries a staff override. */
  compliant: boolean
}

/**
 * Evaluates a stored `BankAccount` against the live `bankNamePolicy`.
 * An account marked with `nameCheckOverrideAt` is accepted regardless of the policy.
 */
export function evaluateBankAccountNamePolicy(
  memberName: string,
  account: BankAccountPolicySubject,
  policy: BankNamePolicy = DEFAULT_BANK_NAME_POLICY,
): BankAccountPolicyEvaluation {
  const match = matchesNamePolicy(memberName, account.accountName, policy)
  const overridden = Boolean(account.nameCheckOverrideAt)
  return {
    ...match,
    overridden,
    compliant: overridden || match.isMatch,
  }
}

export type OverrideReasonValidationResult =
  | { ok: true; reason: string }
  | { ok: false; error: string }

/**
 * Validates the written reason required whenever staff override a bank name-match mismatch.
 */
export function validateNameOverrideReason(
  rawReason: string | null | undefined,
): OverrideReasonValidationResult {
  const trimmed = (rawReason ?? '').trim()
  if (trimmed.length < MIN_NAME_OVERRIDE_REASON_LENGTH) {
    return {
      ok: false,
      error: `Provide a written override reason of at least ${MIN_NAME_OVERRIDE_REASON_LENGTH} characters.`,
    }
  }
  if (trimmed.length > MAX_NAME_OVERRIDE_REASON_LENGTH) {
    return {
      ok: false,
      error: `Override reason must be ${MAX_NAME_OVERRIDE_REASON_LENGTH} characters or fewer.`,
    }
  }
  return { ok: true, reason: trimmed }
}
