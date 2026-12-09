/**
 * Next-of-kin rules (UF-13). Pure and client-safe.
 *
 * - The next of kin's bank account is resolved with the bank (bank + 10-digit number gives the
 *   account name); the account name is never typed and the server resolves it again.
 * - **No name-match rule** (`bankNamePolicy` is about the member's own accounts): the account
 *   belongs to the next of kin. When the resolved name shares no name with the next of kin's
 *   name we only warn (ASSUMPTION OQ-41: warn, don't block, until the owner decides; see
 *   `docs/decisions/open-questions.md`).
 * - Rows created before UF-13 may hold `'Not Specified'` in any optional column (registration
 *   stored it for missing values). Display them as "Not provided".
 */

import { normalizeNameTokens } from '@/lib/domain/bank-name-policy'

/** Placeholder older registrations stored for a missing next-of-kin value. */
export const LEGACY_UNSPECIFIED_VALUE = 'Not Specified'

/** Text shown instead of a missing or legacy placeholder value. */
export const NOT_PROVIDED_LABEL = 'Not provided'

/** Warning shown when the account name shares no name with the next of kin. */
export const NEXT_OF_KIN_NAME_WARNING =
  'This account name shares no name with your next of kin. Check that the account belongs to them.'

/** Staff wording of the same warning (review queue, member page). */
export const NEXT_OF_KIN_NAME_WARNING_STAFF =
  'Account name shares no name with the next of kin'

/** True for an empty value or the legacy `'Not Specified'` placeholder. */
export function isUnspecifiedNextOfKinValue(value: string | null | undefined): boolean {
  const clean = (value ?? '').trim()
  return clean === '' || clean.toLowerCase() === LEGACY_UNSPECIFIED_VALUE.toLowerCase()
}

/** The value, or `fallback` when it is empty or the legacy placeholder. */
export function displayNextOfKinValue(
  value: string | null | undefined,
  fallback: string = NOT_PROVIDED_LABEL,
): string {
  return isUnspecifiedNextOfKinValue(value) ? fallback : (value ?? '').trim()
}

/** The value for a form's default, with the legacy placeholder turned into an empty field. */
export function nextOfKinFormValue(value: string | null | undefined): string {
  return isUnspecifiedNextOfKinValue(value) ? '' : (value ?? '').trim()
}

/**
 * True when the next of kin has a usable bank account on record: a bank, a 10-digit number and
 * an account name, none of them the legacy placeholder.
 */
export function hasNextOfKinBankAccount(nok: {
  bankName?: string | null
  accountNumber?: string | null
  accountName?: string | null
}): boolean {
  return (
    !isUnspecifiedNextOfKinValue(nok.bankName) &&
    /^\d{10}$/.test((nok.accountNumber ?? '').trim()) &&
    !isUnspecifiedNextOfKinValue(nok.accountName)
  )
}

/**
 * Whether the resolved account name shares at least one name with the next of kin's name
 * (titles and initials ignored, any order). Returns `true` when either name is missing, so the
 * warning only shows when there is something to compare.
 */
export function nextOfKinNameSharesToken(
  nextOfKinName: string | null | undefined,
  accountName: string | null | undefined,
): boolean {
  const kin = new Set(normalizeNameTokens(nextOfKinName ?? ''))
  const account = normalizeNameTokens(accountName ?? '')
  if (kin.size === 0 || account.length === 0) return true
  return account.some((token) => kin.has(token))
}
