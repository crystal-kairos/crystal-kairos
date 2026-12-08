import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import { hashSha256 } from '@/lib/authz/crypto'
import { AppError } from '@/lib/errors/app-error'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import {
  describeUserAgent,
  isTrustedDeviceUsable,
  normaliseTrustedDeviceDays,
  trustedDeviceExpiry,
  TrustedDeviceRevokeReason,
  type TrustedDeviceRevokeReasonType,
} from '@/lib/domain/trusted-device'

/**
 * UF-04: trusted devices. A user with MFA may tick "don't ask for a code on this device" on the
 * MFA challenge; the browser then gets an httpOnly cookie with a random token, and the next
 * password sign-in on that browser counts as having passed the challenge. Step-up is never skipped.
 */

type Db = Prisma.TransactionClient

/** Cookies need `Secure` except when the app itself runs on plain http (local development). */
export function trustedDeviceCookieIsSecure(): boolean {
  const appUrl = process.env.NEXTAUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? ''
  return !appUrl.startsWith('http://')
}

/** `__Host-` pins the cookie to this host and path `/` (only allowed on secure cookies). */
export function trustedDeviceCookieName(): string {
  return trustedDeviceCookieIsSecure() ? '__Host-ck-trusted-device' : 'ck-trusted-device'
}

export function trustedDeviceCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    secure: trustedDeviceCookieIsSecure(),
    sameSite: 'lax' as const,
    path: '/',
    expires: expiresAt,
  }
}

export function hashTrustedDeviceToken(rawToken: string): string {
  return hashSha256(rawToken, 'trusted-device')
}

/** Days a device stays trusted; 0 means the option is off. */
export async function getTrustedDeviceDays(): Promise<number> {
  return normaliseTrustedDeviceDays(await getSocietySetting('mfaTrustedDeviceDays'))
}

/**
 * Creates a trusted device for the user's current browser. Returns the raw token for the
 * cookie (only its hash is stored). Refused when the option is off or the user has no MFA.
 */
export async function createTrustedDevice(params: {
  userId: string
  userAgent?: string | null
  sessionId?: string | null
  now?: Date
  db?: typeof prisma
}): Promise<{ rawToken: string; expiresAt: Date; deviceId: string }> {
  const db = params.db ?? prisma
  const now = params.now ?? new Date()
  const days = await getTrustedDeviceDays()
  if (days <= 0) {
    throw new AppError('FEATURE_DISABLED', 'Trusted devices are turned off.', { statusCode: 409 })
  }

  const user = await db.user.findUnique({
    where: { id: params.userId },
    select: { id: true, mfaEnabled: true, isActive: true },
  })
  if (!user || !user.mfaEnabled || user.isActive === false) {
    throw new AppError('FORBIDDEN', 'This account cannot trust a device.', { statusCode: 403 })
  }

  const rawToken = crypto.randomBytes(32).toString('base64url')
  const expiresAt = trustedDeviceExpiry(now, days)
  const label = describeUserAgent(params.userAgent)

  const device = await db.$transaction(async (tx) => {
    const created = await tx.trustedDevice.create({
      data: {
        userId: user.id,
        tokenHash: hashTrustedDeviceToken(rawToken),
        label,
        createdAt: now,
        expiresAt,
      },
    })
    await recordAuditEvent(
      {
        actorId: user.id,
        affectedUserId: user.id,
        action: AuditAction.AUTH_TRUSTED_DEVICE_ADDED,
        entityType: 'TrustedDevice',
        entityId: created.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: { label, days, expiresAt: expiresAt.toISOString(), sessionId: params.sessionId ?? null },
      },
      tx,
    )
    return created
  })

  return { rawToken, expiresAt, deviceId: device.id }
}

/**
 * Sign-in check: does the browser's cookie token belong to an active, unexpired trusted device
 * of this user? On a match it records `lastUsedAt` and an audit event and returns true.
 * A cookie of another user, an expired or revoked device, or the option being off returns false.
 */
export async function checkTrustedDeviceForSignIn(params: {
  userId: string
  rawToken: string | null | undefined
  now?: Date
  db?: typeof prisma
}): Promise<{ trusted: boolean; deviceId?: string }> {
  const db = params.db ?? prisma
  const now = params.now ?? new Date()
  const rawToken = params.rawToken?.trim()
  if (!rawToken) return { trusted: false }

  if ((await getTrustedDeviceDays()) <= 0) return { trusted: false }

  const device = await db.trustedDevice.findUnique({
    where: { tokenHash: hashTrustedDeviceToken(rawToken) },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      revokedAt: true,
      label: true,
      user: { select: { mfaEnabled: true, isActive: true } },
    },
  })
  if (!device || !isTrustedDeviceUsable(device, params.userId, now)) {
    return { trusted: false }
  }
  if (!device.user.mfaEnabled || device.user.isActive === false) return { trusted: false }

  // Conditional update: a device revoked a moment ago is not used.
  const touched = await db.trustedDevice.updateMany({
    where: { id: device.id, userId: params.userId, revokedAt: null, expiresAt: { gt: now } },
    data: { lastUsedAt: now },
  })
  if (touched.count !== 1) return { trusted: false }

  await recordAuditEvent({
    actorId: params.userId,
    affectedUserId: params.userId,
    action: AuditAction.AUTH_MFA_SKIPPED_TRUSTED_DEVICE,
    entityType: 'TrustedDevice',
    entityId: device.id,
    outcome: AuditOutcome.SUCCESS,
    metadata: { label: device.label },
  }).catch(() => {})

  return { trusted: true, deviceId: device.id }
}

export interface TrustedDeviceListItem {
  id: string
  label: string | null
  createdAt: Date
  lastUsedAt: Date | null
  expiresAt: Date
  isCurrent: boolean
}

/** The user's active (not revoked, not expired) trusted devices, newest first. */
export async function listActiveTrustedDevices(params: {
  userId: string
  currentRawToken?: string | null
  now?: Date
  db?: typeof prisma
}): Promise<TrustedDeviceListItem[]> {
  const db = params.db ?? prisma
  const now = params.now ?? new Date()
  const currentHash = params.currentRawToken ? hashTrustedDeviceToken(params.currentRawToken) : null
  const rows = await db.trustedDevice.findMany({
    where: { userId: params.userId, revokedAt: null, expiresAt: { gt: now } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, label: true, createdAt: true, lastUsedAt: true, expiresAt: true, tokenHash: true },
  })
  return rows.map(({ tokenHash, ...row }) => ({ ...row, isCurrent: tokenHash === currentHash }))
}

/** Revokes one of the user's own devices. Returns false when it was not found or already revoked. */
export async function revokeTrustedDevice(params: {
  userId: string
  deviceId: string
  actorId?: string
  db?: typeof prisma
}): Promise<boolean> {
  const db = params.db ?? prisma
  return db.$transaction(async (tx) => {
    const res = await tx.trustedDevice.updateMany({
      where: { id: params.deviceId, userId: params.userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: TrustedDeviceRevokeReason.USER_REVOKED },
    })
    if (res.count !== 1) return false
    await recordAuditEvent(
      {
        actorId: params.actorId ?? params.userId,
        affectedUserId: params.userId,
        action: AuditAction.AUTH_TRUSTED_DEVICE_REVOKED,
        entityType: 'TrustedDevice',
        entityId: params.deviceId,
        outcome: AuditOutcome.SUCCESS,
        metadata: { reason: TrustedDeviceRevokeReason.USER_REVOKED, count: 1 },
      },
      tx,
    )
    return true
  })
}

/**
 * Revokes every trusted device of a user (password change/reset, MFA reset, new backup codes,
 * "sign out all sessions", deactivation, lockout). Rows are kept; an audit event is written when
 * anything was revoked. Pass the caller's transaction so it commits with the triggering change.
 */
export async function revokeAllTrustedDevices(
  db: Db,
  params: { userId: string; reason: TrustedDeviceRevokeReasonType; actorId?: string | null; now?: Date },
): Promise<number> {
  const now = params.now ?? new Date()
  const res = await db.trustedDevice.updateMany({
    where: { userId: params.userId, revokedAt: null },
    data: { revokedAt: now, revokedReason: params.reason },
  })
  if (res.count > 0) {
    await recordAuditEvent(
      {
        actorId: params.actorId ?? params.userId,
        affectedUserId: params.userId,
        action: AuditAction.AUTH_TRUSTED_DEVICE_REVOKED,
        entityType: 'User',
        entityId: params.userId,
        outcome: AuditOutcome.SUCCESS,
        metadata: { reason: params.reason, count: res.count, allDevices: true },
      },
      db,
    )
  }
  return res.count
}
