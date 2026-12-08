import { describe, expect, it } from 'vitest'
import {
  describeUserAgent,
  isTrustedDeviceUsable,
  MAX_TRUSTED_DEVICE_DAYS,
  normaliseTrustedDeviceDays,
  readCookieValue,
  trustedDeviceExpiry,
} from '@/lib/domain/trusted-device'
import {
  backupCodesClipboardText,
  backupCodesFileName,
  backupCodesFileText,
  BACKUP_CODES_WARNING,
} from '@/lib/domain/backup-codes'

describe('UF-04 trusted devices: pure rules', () => {
  const now = new Date('2026-12-08T10:00:00.000Z')

  it('normalises the trusted-device days setting (0 = off, capped, whole days)', () => {
    expect(normaliseTrustedDeviceDays(7)).toBe(7)
    expect(normaliseTrustedDeviceDays('7')).toBe(7)
    expect(normaliseTrustedDeviceDays(7.9)).toBe(7)
    expect(normaliseTrustedDeviceDays(0)).toBe(0)
    expect(normaliseTrustedDeviceDays(-3)).toBe(0)
    expect(normaliseTrustedDeviceDays('abc')).toBe(0)
    expect(normaliseTrustedDeviceDays(null)).toBe(0)
    expect(normaliseTrustedDeviceDays(undefined)).toBe(0)
    expect(normaliseTrustedDeviceDays(Number.NaN)).toBe(0)
    expect(normaliseTrustedDeviceDays(365)).toBe(MAX_TRUSTED_DEVICE_DAYS)
  })

  it('expires the device the configured number of days later', () => {
    expect(trustedDeviceExpiry(now, 7).toISOString()).toBe('2026-12-15T10:00:00.000Z')
  })

  it('a device is usable only for its own user, before expiry and while not revoked', () => {
    const device = { userId: 'u1', expiresAt: new Date('2026-12-15T10:00:00.000Z'), revokedAt: null }
    expect(isTrustedDeviceUsable(device, 'u1', now)).toBe(true)
    expect(isTrustedDeviceUsable(device, 'u2', now)).toBe(false)
    expect(isTrustedDeviceUsable({ ...device, revokedAt: now }, 'u1', now)).toBe(false)
    expect(isTrustedDeviceUsable(device, 'u1', new Date('2026-12-15T10:00:00.000Z'))).toBe(false)
    expect(isTrustedDeviceUsable(null, 'u1', now)).toBe(false)
  })

  it('labels a browser without version numbers', () => {
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome on Windows')
    expect(
      describeUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari on iOS')
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome on Android')
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('Edge on Windows')
    expect(describeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:132.0) Gecko/20100101 Firefox/132.0')).toBe(
      'Firefox on macOS',
    )
    expect(describeUserAgent('')).toBe('Unknown browser')
    expect(describeUserAgent(null)).toBe('Unknown browser')
    expect(describeUserAgent('curl/8.0')).toBe('Unknown browser')
  })

  it('reads one cookie from a Cookie header', () => {
    const header = 'a=1; ck-trusted-device=abc%2Ddef; other=x'
    expect(readCookieValue(header, 'ck-trusted-device')).toBe('abc-def')
    expect(readCookieValue(header, 'missing')).toBeNull()
    expect(readCookieValue('x-ck-trusted-device=nope', 'ck-trusted-device')).toBeNull()
    expect(readCookieValue('ck-trusted-device=%E0%A4%A', 'ck-trusted-device')).toBeNull()
    expect(readCookieValue('ck-trusted-device=', 'ck-trusted-device')).toBeNull()
    expect(readCookieValue(null, 'ck-trusted-device')).toBeNull()
  })
})

describe('UF-04 backup-code file', () => {
  const now = new Date('2026-12-08T23:30:00.000Z') // already 9 December in Lagos

  it('names the file with the Lagos date', () => {
    expect(backupCodesFileName(now)).toBe('crystal-kairos-backup-codes-2026-12-09.txt')
  })

  it('holds every code plus the one-line warning', () => {
    const codes = ['AAAA-BBBB', 'CCCC-DDDD']
    const text = backupCodesFileText(codes, now)
    expect(text).toContain(BACKUP_CODES_WARNING)
    expect(text.split('\n')).toEqual(expect.arrayContaining(codes))
    expect(backupCodesClipboardText(codes)).toBe('AAAA-BBBB\nCCCC-DDDD')
  })
})
