/**
 * Normalised bank reference for duplicate matching (P3-07, §2.10): case, spaces and punctuation
 * do not matter ("TRF-123 456" and "trf123456" are the same reference). Empty → null.
 */
export function normaliseBankReference(ref: string | null | undefined): string | null {
  const v = (ref ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return v.length > 0 ? v : null
}
