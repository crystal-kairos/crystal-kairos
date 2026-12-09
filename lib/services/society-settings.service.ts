import { prisma } from '@/lib/prisma'
import { Prisma, UserRole } from '@/generated/prisma/client'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import type { BankNamePolicy } from '@/lib/domain/bank-name-policy'

export interface SocietySettingsMap {
  finalNoticeDays: number
  maxBackdateDays: number
  savingsFirstDepositWindowDays: number
  loanApplicationFee: number
  loanOfferValidityDays: number
  ownSavingsLienMode: 'FULL' | 'REQUIRED_PORTION'
  minWalletWithdrawal: number
  dualControlThreshold: number
  reversalOwnerThreshold: number
  sessionMaxAgeHours: number
  sessionIdleMinutes: number
  maxConsecutiveFailedLogins: number
  lockoutDurationMinutes: number
  /** P3-07: receipts waiting longer than this are flagged in the review queue. */
  paymentReviewSlaHours: number
  /** P3-08 (OQ-26): open wallet withdrawals waiting longer than this are flagged in the queue. */
  walletWithdrawalAgeingAlertHours: number
  /** P3-10: unmatched unidentified deposits older than this many days are flagged on the admin dashboard. */
  unidentifiedDepositAlertDays: number
  /** P4-04: due reminders (and guarantor-consent reminders) go out this many days ahead. */
  dueReminderLeadDays: number
  /** P4-04: the owner is alerted when a scheduled job has not succeeded for this many hours. */
  jobStaleAlertHours: number
  // UF-04: trusted devices
  /** Days a browser may skip the MFA login challenge after the user ticks "don't ask"; 0 turns the option off. */
  mfaTrustedDeviceDays: number
  // UF-05: staff enrol-on-behalf switches (OQ-23)
  /** Allow staff with SAVINGS_MANAGE to subscribe an approved member to a savings plan on their behalf. */
  allowStaffEnrolSavings: boolean
  /** Allow staff with EAJO_MANAGE to file an e-ajo application for an approved member on their behalf. */
  allowStaffEnrolEAjo: boolean
  // UF-07: old membership numbers
  /** When true, members see their old membership number struck through alongside the new one; staff always see it. */
  showLegacyMembershipNumber: boolean
  // UF-09: bank name-match policy
  /** Policy governing how bank-resolved account names must match member names (`STRICT` | `PARTIAL` | `RELAXED`). */
  bankNamePolicy: BankNamePolicy
}

export const DEFAULT_SOCIETY_SETTINGS: SocietySettingsMap = {
  finalNoticeDays: 7,
  maxBackdateDays: 30,
  savingsFirstDepositWindowDays: 14,
  loanApplicationFee: 0,
  // ASSUMPTION OQ-13: an approved loan offer must be accepted within 14 days
  loanOfferValidityDays: 14,
  ownSavingsLienMode: 'FULL',
  minWalletWithdrawal: 1000,
  dualControlThreshold: 500000,
  // A-13 (owner, wave 4 gate 2026-12-02): reversals above ₦500,000 or older than 30 days need the OWNER
  reversalOwnerThreshold: 500000,
  sessionMaxAgeHours: 24,
  sessionIdleMinutes: 30,
  maxConsecutiveFailedLogins: 5,
  lockoutDurationMinutes: 15,
  paymentReviewSlaHours: 48,
  walletWithdrawalAgeingAlertHours: 48,
  unidentifiedDepositAlertDays: 7,
  dueReminderLeadDays: 3,
  jobStaleAlertHours: 36,
  // UF-04 (owner request 2026-12-08)
  mfaTrustedDeviceDays: 7,
  // UF-05: off by default; owner enables in Settings -> Society (OQ-23)
  allowStaffEnrolSavings: false,
  allowStaffEnrolEAjo: false,
  // UF-07 (owner decision 2026-12-08)
  showLegacyMembershipNumber: true,
  // UF-09 (owner decision 2026-12-08): default PARTIAL (at least two name tokens in common)
  bankNamePolicy: 'PARTIAL',
}

function unwrapSettingValue<K extends keyof SocietySettingsMap>(
  key: K,
  raw: unknown,
  fallback?: SocietySettingsMap[K],
): SocietySettingsMap[K] {
  if (raw === null || raw === undefined) {
    return (fallback ?? DEFAULT_SOCIETY_SETTINGS[key]) as SocietySettingsMap[K]
  }
  if (typeof raw === 'object' && 'value' in raw) {
    const inner = (raw as { value: unknown }).value
    if (inner !== null && inner !== undefined) {
      return inner as SocietySettingsMap[K]
    }
    return (fallback ?? DEFAULT_SOCIETY_SETTINGS[key]) as SocietySettingsMap[K]
  }
  return raw as SocietySettingsMap[K]
}

export interface SocietySettingSnapshot<V = unknown> {
  value: V
  updatedAt: Date | null
  updatedBy: string | null
  isDefault: boolean
}

/**
 * Gets a typed society setting, falling back to system defaults.
 */
export async function getSocietySetting<K extends keyof SocietySettingsMap>(
  key: K,
  fallback?: SocietySettingsMap[K]
): Promise<SocietySettingsMap[K]> {
  try {
    const record = await prisma.societySetting.findUnique({
      where: { key: key as string },
    })

    if (!record || record.value === null || record.value === undefined) {
      return (fallback ?? DEFAULT_SOCIETY_SETTINGS[key]) as SocietySettingsMap[K]
    }

    return unwrapSettingValue(key, record.value, fallback)
  } catch {
    return (fallback ?? DEFAULT_SOCIETY_SETTINGS[key]) as SocietySettingsMap[K]
  }
}

/**
 * Batch-reads a set of society settings in one query, falling back to `DEFAULT_SOCIETY_SETTINGS`.
 */
export async function getSocietySettings<K extends keyof SocietySettingsMap>(
  keys: readonly K[],
): Promise<Record<K, SocietySettingSnapshot<SocietySettingsMap[K]>>> {
  const uniqueKeys = Array.from(new Set(keys))
  const records =
    uniqueKeys.length > 0
      ? await prisma.societySetting.findMany({
          where: { key: { in: uniqueKeys as string[] } },
        })
      : []

  const byKey = new Map(records.map((r) => [r.key, r]))
  const result = {} as Record<K, SocietySettingSnapshot<SocietySettingsMap[K]>>

  for (const key of uniqueKeys) {
    const record = byKey.get(key as string)
    if (!record || record.value === null || record.value === undefined) {
      result[key] = {
        value: DEFAULT_SOCIETY_SETTINGS[key],
        updatedAt: null,
        updatedBy: null,
        isDefault: true,
      }
    } else {
      result[key] = {
        value: unwrapSettingValue(key, record.value),
        updatedAt: record.updatedAt,
        updatedBy: record.updatedBy,
        isDefault: false,
      }
    }
  }

  return result
}

export interface SetSocietySettingOptions {
  actorRole?: UserRole | null
}

/**
 * Sets a typed society setting with updater audit tracking (recording old and new value).
 * Runs in its own transaction; use `setSocietySettingInTx` to change several settings atomically.
 */
export async function setSocietySetting<K extends keyof SocietySettingsMap>(
  key: K,
  value: SocietySettingsMap[K],
  updatedById?: string,
  options?: SetSocietySettingOptions,
): Promise<{ oldValue: SocietySettingsMap[K]; newValue: SocietySettingsMap[K] }> {
  return prisma.$transaction((tx) => setSocietySettingInTx(tx, key, value, updatedById, options))
}

/** Reads one setting's current value inside a transaction (default when unset). */
export async function getSocietySettingInTx<K extends keyof SocietySettingsMap>(
  tx: Prisma.TransactionClient,
  key: K,
): Promise<SocietySettingsMap[K]> {
  const existing = await tx.societySetting.findUnique({ where: { key: key as string } })
  return existing ? unwrapSettingValue(key, existing.value) : DEFAULT_SOCIETY_SETTINGS[key]
}

/**
 * `setSocietySetting` inside the caller's transaction: the write and its audit event
 * (old and new value) commit or roll back together with the caller's other changes.
 */
export async function setSocietySettingInTx<K extends keyof SocietySettingsMap>(
  tx: Prisma.TransactionClient,
  key: K,
  value: SocietySettingsMap[K],
  updatedById?: string,
  options?: SetSocietySettingOptions,
): Promise<{ oldValue: SocietySettingsMap[K]; newValue: SocietySettingsMap[K] }> {
  const jsonValue = value as unknown as Prisma.InputJsonValue

  const existing = await tx.societySetting.findUnique({
    where: { key: key as string },
  })
  const oldValue = existing
    ? unwrapSettingValue(key, existing.value)
    : DEFAULT_SOCIETY_SETTINGS[key]

  await tx.societySetting.upsert({
    where: { key: key as string },
    create: {
      key: key as string,
      value: jsonValue,
      updatedBy: updatedById ?? null,
    },
    update: {
      value: jsonValue,
      updatedBy: updatedById ?? null,
    },
  })

  await recordAuditEvent(
    {
      actorId: updatedById ?? null,
      actorRole: options?.actorRole ?? null,
      action: AuditAction.SETTING_CHANGED,
      entityType: 'SocietySetting',
      entityId: key as string,
      outcome: AuditOutcome.SUCCESS,
      beforeState: { key, value: oldValue, isDefault: !existing },
      afterState: { key, value },
      metadata: {
        key,
        oldValue,
        newValue: value,
        updatedById: updatedById ?? null,
      },
    },
    tx,
  )

  return { oldValue, newValue: value }
}
