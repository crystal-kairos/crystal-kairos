/**
 * UF-04: the downloadable backup-code file. Client-safe (used on the security page).
 */

export const BACKUP_CODES_WARNING =
  'Keep them secret: anyone with one of these codes can sign in without your authenticator app.'

function lagosDate(now: Date): string {
  // en-CA gives YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

export function backupCodesFileName(now: Date = new Date()): string {
  return `crystal-kairos-backup-codes-${lagosDate(now)}.txt`
}

export function backupCodesFileText(codes: string[], now: Date = new Date()): string {
  return [
    `Crystal Kairos backup codes (${lagosDate(now)})`,
    BACKUP_CODES_WARNING,
    '',
    ...codes,
    '',
  ].join('\n')
}

/** Text put on the clipboard by "Copy all": one code per line. */
export function backupCodesClipboardText(codes: string[]): string {
  return codes.join('\n')
}
