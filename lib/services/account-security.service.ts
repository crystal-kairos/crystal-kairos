/**
 * OQ-42 / F-01: account-security controls on the staff screens — reset MFA, unlock, sign out
 * everywhere, deactivate, reactivate another user's account. Each change takes a written reason,
 * runs in one transaction under the user's lock, re-checks the rules of `lib/domain/account-security.ts`
 * against the stored state and writes one audit event (reason included, no email address).
 * Step-up is checked by the action before this service is called.
 */
import { Prisma } from '@/generated/prisma/client'
import { UserDeactivationReason, UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { lockMembers } from '@/lib/db/concurrency'
import { AppError } from '@/lib/errors/app-error'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import { revokeAllTrustedDevices } from '@/lib/services/trusted-device.service'
import { TrustedDeviceRevokeReason } from '@/lib/domain/trusted-device'
import { findSettlementCaseForMember } from '@/lib/services/settlement-freeze'
import { notifySecurityEvent } from '@/lib/services/security-notifications'
import {
  checkAccountSecurityOperation,
  checkAllAccountSecurityOperations,
  hasAccountSecurityAuthority,
  isAccountLocked,
  validateAccountActionReason,
  type AccountSecurityActor,
  type AccountSecurityOperation,
  type AccountSecurityTarget,
  type OperationCheck,
} from '@/lib/domain/account-security'

type Tx = Prisma.TransactionClient

export interface AccountSecurityStatus {
  userId: string
  role: UserRole
  isActive: boolean
  deactivatedAt: Date | null
  deactivationReason: UserDeactivationReason | null
  mfaEnabled: boolean
  mfaResetAt: Date | null
  lockedUntil: Date | null
  isLocked: boolean
  lockoutCount: number
  lastLoginAt: Date | null
  activeSessionCount: number
  activeTrustedDeviceCount: number
  checks: Record<AccountSecurityOperation, OperationCheck>
}

async function loadTarget(db: Tx | typeof prisma, userId: string, now: Date) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      isActive: true,
      deactivatedAt: true,
      deactivationReason: true,
      mfaEnabled: true,
      mfaResetAt: true,
      lockedUntil: true,
      lockoutCount: true,
      lastLoginAt: true,
    },
  })
  if (!user) return null
  const [activeSessionCount, activeTrustedDeviceCount] = await Promise.all([
    db.userSession.count({ where: { userId, revokedAt: null, expiresAt: { gt: now } } }),
    db.trustedDevice.count({ where: { userId, revokedAt: null, expiresAt: { gt: now } } }),
  ])
  return { user, activeSessionCount, activeTrustedDeviceCount }
}

function toTarget(
  loaded: NonNullable<Awaited<ReturnType<typeof loadTarget>>>,
): AccountSecurityTarget {
  return {
    id: loaded.user.id,
    role: loaded.user.role,
    isActive: loaded.user.isActive,
    mfaEnabled: loaded.user.mfaEnabled,
    lockedUntil: loaded.user.lockedUntil,
    activeSessionCount: loaded.activeSessionCount,
  }
}

/**
 * Current security state of an account and what this actor may do to it. Returns `null` when the
 * actor may do none of the operations to this kind of account (the page then hides the panel).
 */
export async function getAccountSecurityStatus(
  actor: AccountSecurityActor,
  targetUserId: string,
  now: Date = new Date(),
  db: typeof prisma = prisma,
): Promise<AccountSecurityStatus | null> {
  const loaded = await loadTarget(db, targetUserId, now)
  if (!loaded) return null
  const target = toTarget(loaded)
  const anyAuthority = (['RESET_MFA', 'SIGN_OUT_EVERYWHERE'] as const).some(
    (op) => hasAccountSecurityAuthority(actor, target, op).allowed,
  )
  if (!anyAuthority) return null
  return {
    userId: loaded.user.id,
    role: loaded.user.role,
    isActive: loaded.user.isActive,
    deactivatedAt: loaded.user.deactivatedAt,
    deactivationReason: loaded.user.deactivationReason,
    mfaEnabled: loaded.user.mfaEnabled,
    mfaResetAt: loaded.user.mfaResetAt,
    lockedUntil: loaded.user.lockedUntil,
    isLocked: isAccountLocked(loaded.user.lockedUntil, now),
    lockoutCount: loaded.user.lockoutCount,
    lastLoginAt: loaded.user.lastLoginAt,
    activeSessionCount: loaded.activeSessionCount,
    activeTrustedDeviceCount: loaded.activeTrustedDeviceCount,
    checks: checkAllAccountSecurityOperations(actor, target, now),
  }
}

export interface AccountSecurityOperationInput {
  actor: AccountSecurityActor
  targetUserId: string
  operation: AccountSecurityOperation
  reason: string
  now?: Date
}

export interface AccountSecurityOperationResult {
  operation: AccountSecurityOperation
  userId: string
  sessionsEnded: number
}

/** Applies one account-security operation. Throws `AppError` with the rule's code when refused. */
export async function performAccountSecurityOperation(
  input: AccountSecurityOperationInput,
): Promise<AccountSecurityOperationResult> {
  const reasonCheck = validateAccountActionReason(input.reason)
  if (!reasonCheck.ok) {
    throw new AppError('VALIDATION_ERROR', reasonCheck.error, {
      fieldErrors: { reason: [reasonCheck.error] },
    })
  }
  const reason = reasonCheck.reason
  const now = input.now ?? new Date()
  const { actor, targetUserId, operation } = input

  const result = await prisma.$transaction(async (tx) => {
    await lockMembers(tx, [targetUserId])
    const loaded = await loadTarget(tx, targetUserId, now)
    if (!loaded) throw new AppError('NOT_FOUND', 'User not found.')
    const target = toTarget(loaded)

    const check = checkAccountSecurityOperation(actor, target, operation, now)
    if (!check.allowed) {
      const code = check.code === 'FORBIDDEN' || check.code === 'SELF_ACTION_FORBIDDEN' ? 'FORBIDDEN' : 'CONFLICT'
      throw new AppError(code, check.reason)
    }

    const base = {
      actorId: actor.id,
      actorRole: actor.role as UserRole,
      affectedUserId: target.id,
      entityType: 'User',
      entityId: target.id,
      outcome: AuditOutcome.SUCCESS,
    }
    const common = { reason, targetRole: target.role, via: 'ACCOUNT_SECURITY_PANEL' }

    switch (operation) {
      case 'RESET_MFA': {
        await revokeAllTrustedDevices(tx, {
          userId: target.id,
          reason: TrustedDeviceRevokeReason.MFA_RESET,
          actorId: actor.id,
          now,
        })
        const sessions = await endSessions(tx, target.id, now)
        await tx.user.update({
          where: { id: target.id },
          data: {
            mfaEnabled: false,
            mfaSecret: null,
            mfaBackupCodes: Prisma.DbNull,
            mfaLastTotpStep: null,
            mfaResetAt: now,
            sessionVersion: { increment: 1 },
          },
        })
        await recordAuditEvent(
          {
            ...base,
            action: AuditAction.AUTH_MFA_RESET,
            metadata: { ...common, mfaEnabled: false, resetByUserId: actor.id, sessionsEnded: sessions },
          },
          tx,
        )
        return { sessionsEnded: sessions }
      }
      case 'UNLOCK': {
        await tx.user.update({
          where: { id: target.id },
          data: { lockedUntil: null, lockoutCount: 0 },
        })
        await recordAuditEvent(
          {
            ...base,
            action: AuditAction.AUTH_ACCOUNT_UNLOCKED,
            metadata: {
              ...common,
              wasLockedUntil: loaded.user.lockedUntil?.toISOString() ?? null,
              lockoutCount: loaded.user.lockoutCount,
            },
          },
          tx,
        )
        return { sessionsEnded: 0 }
      }
      case 'SIGN_OUT_EVERYWHERE': {
        await revokeAllTrustedDevices(tx, {
          userId: target.id,
          reason: TrustedDeviceRevokeReason.ALL_SESSIONS_REVOKED,
          actorId: actor.id,
          now,
        })
        const sessions = await endSessions(tx, target.id, now)
        await tx.user.update({
          where: { id: target.id },
          data: { sessionVersion: { increment: 1 } },
        })
        await recordAuditEvent(
          {
            ...base,
            action: AuditAction.AUTH_SIGNED_OUT_BY_OWNER,
            metadata: { ...common, sessionsEnded: sessions },
          },
          tx,
        )
        return { sessionsEnded: sessions }
      }
      case 'DEACTIVATE': {
        const updated = await tx.user.updateMany({
          where: { id: target.id, isActive: true },
          data: {
            isActive: false,
            deactivatedAt: now,
            deactivatedById: actor.id,
            deactivationReason: UserDeactivationReason.ADMIN_ACTION,
            sessionVersion: { increment: 1 },
          },
        })
        if (updated.count !== 1) throw new AppError('STALE_STATE', 'The account changed. Reload and try again.')
        const sessions = await endSessions(tx, target.id, now)
        await revokeAllTrustedDevices(tx, {
          userId: target.id,
          reason: TrustedDeviceRevokeReason.ACCOUNT_DEACTIVATED,
          actorId: actor.id,
          now,
        })
        await recordAuditEvent(
          {
            ...base,
            action: AuditAction.MEMBER_DEACTIVATED,
            metadata: { ...common, deactivationReason: UserDeactivationReason.ADMIN_ACTION, sessionsEnded: sessions },
          },
          tx,
        )
        return { sessionsEnded: sessions }
      }
      case 'REACTIVATE': {
        if (target.role === UserRole.USER) {
          const settlement = await findSettlementCaseForMember(tx, target.id)
          if (settlement) {
            throw new AppError(
              'MEMBER_IN_SETTLEMENT',
              `This member has settlement case ${settlement.caseNumber}. Only cancelling the case (owner) can reopen the account.`,
            )
          }
        }
        const updated = await tx.user.updateMany({
          where: { id: target.id, isActive: false },
          data: {
            isActive: true,
            deactivatedAt: null,
            deactivatedById: null,
            deactivationReason: null,
            sessionVersion: { increment: 1 },
          },
        })
        if (updated.count !== 1) throw new AppError('STALE_STATE', 'The account changed. Reload and try again.')
        await recordAuditEvent(
          {
            ...base,
            action: AuditAction.MEMBER_REACTIVATED,
            metadata: {
              ...common,
              previousDeactivationReason: loaded.user.deactivationReason,
            },
          },
          tx,
        )
        return { sessionsEnded: 0 }
      }
    }
  })

  // Best-effort notices after commit (never throw). Signing out has no catalogue event; the user
  // simply has to sign in again.
  const notice = NOTICE_BY_OPERATION[operation]
  if (notice) await notifySecurityEvent(targetUserId, notice, { actorId: actor.id }).catch(() => {})

  return { operation, userId: targetUserId, sessionsEnded: result.sessionsEnded }
}

const NOTICE_BY_OPERATION: Partial<
  Record<AccountSecurityOperation, Parameters<typeof notifySecurityEvent>[1]>
> = {
  RESET_MFA: 'MFA_RESET',
  UNLOCK: 'ACCOUNT_UNLOCKED',
  DEACTIVATE: 'MEMBER_DEACTIVATED',
  REACTIVATE: 'MEMBER_REACTIVATED',
}

async function endSessions(tx: Tx, userId: string, now: Date): Promise<number> {
  const res = await tx.userSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  })
  return res.count
}
