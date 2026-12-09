/**
 * Pure, client-safe helpers for legacy (pre-app) membership numbers (UF-07).
 *
 * Canonical new numbers (`CK-000001`) are generated on the server in `lib/membership-number.ts`.
 * Legacy numbers come from the society's paper/previous records and can follow any non-empty
 * format up to 64 characters; they are trimmed, nullable, and unique (case-insensitively) where set.
 */

export const MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH = 64

/** Trims a legacy membership number and turns blank/whitespace-only values into `null`. */
export function normaliseLegacyMembershipNumber(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

export type LegacyMembershipNumberValidation =
  | { valid: true; value: string | null }
  | { valid: false; error: string }

/** Validates and normalises an optional legacy membership number. */
export function validateLegacyMembershipNumber(
  value: string | null | undefined,
): LegacyMembershipNumberValidation {
  const trimmed = normaliseLegacyMembershipNumber(value)
  if (trimmed === null) {
    return { valid: true, value: null }
  }
  if (trimmed.length > MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH) {
    return {
      valid: false,
      error: `Old membership number must be at most ${MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH} characters.`,
    }
  }
  if (/[\r\n\t\x00-\x1f\x7f]/.test(trimmed)) {
    return {
      valid: false,
      error: 'Old membership number cannot contain line breaks or control characters.',
    }
  }
  return { valid: true, value: trimmed }
}
