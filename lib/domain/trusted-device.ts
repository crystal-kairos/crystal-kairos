/**
 * UF-04: pure rules for trusted devices (skip the MFA login challenge on one browser for a while).
 * Client-safe: no Node or database imports.
 */

/** Longest period the owner may configure; keeps a forgotten setting from trusting a browser for months. */
export const MAX_TRUSTED_DEVICE_DAYS = 30

/** Why a trusted device was revoked (stored in `TrustedDevice.revokedReason`). */
export const TrustedDeviceRevokeReason = {
  USER_REVOKED: 'USER_REVOKED',
  USER_REVOKED_ALL: 'USER_REVOKED_ALL',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  MFA_RESET: 'MFA_RESET',
  BACKUP_CODES_REPLACED: 'BACKUP_CODES_REPLACED',
  ALL_SESSIONS_REVOKED: 'ALL_SESSIONS_REVOKED',
  ACCOUNT_DEACTIVATED: 'ACCOUNT_DEACTIVATED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
} as const

export type TrustedDeviceRevokeReasonType =
  (typeof TrustedDeviceRevokeReason)[keyof typeof TrustedDeviceRevokeReason]

/**
 * Turns the stored `mfaTrustedDeviceDays` setting into a safe whole number of days.
 * Anything that is not a non-negative number turns the feature off (0); values above
 * `MAX_TRUSTED_DEVICE_DAYS` are capped.
 */
export function normaliseTrustedDeviceDays(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0
  return Math.min(Math.floor(n), MAX_TRUSTED_DEVICE_DAYS)
}

export function trustedDeviceExpiry(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
}

export interface TrustedDeviceState {
  userId: string
  expiresAt: Date
  revokedAt: Date | null
}

/** A device skips the challenge only for its own user, before it expires and while not revoked. */
export function isTrustedDeviceUsable(
  device: TrustedDeviceState | null | undefined,
  userId: string,
  now: Date,
): boolean {
  if (!device) return false
  if (device.userId !== userId) return false
  if (device.revokedAt) return false
  return device.expiresAt.getTime() > now.getTime()
}

function detectBrowser(ua: string): string | null {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge'
  if (/OPR\/|Opera/.test(ua)) return 'Opera'
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet'
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox'
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome'
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari'
  return null
}

function detectOs(ua: string): string | null {
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS'
  if (/Android/.test(ua)) return 'Android'
  if (/Windows/.test(ua)) return 'Windows'
  if (/CrOS/.test(ua)) return 'ChromeOS'
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS'
  if (/Linux/.test(ua)) return 'Linux'
  return null
}

/** A short, non-identifying label such as "Chrome on Windows" (no version numbers). */
export function describeUserAgent(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? '').trim()
  if (!ua) return 'Unknown browser'
  const browser = detectBrowser(ua)
  const os = detectOs(ua)
  if (browser && os) return `${browser} on ${os}`
  if (browser) return browser
  if (os) return `Browser on ${os}`
  return 'Unknown browser'
}

/** Reads one cookie value from a `Cookie` request header (null when absent or malformed). */
export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() !== name) continue
    try {
      const value = decodeURIComponent(part.slice(eq + 1).trim())
      return value || null
    } catch {
      return null
    }
  }
  return null
}
