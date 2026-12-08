import { prisma } from '@/lib/prisma'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'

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
  // UF-07: old membership numbers
  /** When true, members see their old membership number struck through alongside the new one; staff always see it. */
  showLegacyMembershipNumber: boolean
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
  // UF-07 (owner decision 2026-12-08)
  showLegacyMembershipNumber: true,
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

    // JSON value can be raw scalar or wrapped
    const val = record.value as any
    if (typeof val === 'object' && val !== null && 'value' in val) {
      return val.value as SocietySettingsMap[K]
    }
    return val as SocietySettingsMap[K]
  } catch (error) {
    return (fallback ?? DEFAULT_SOCIETY_SETTINGS[key]) as SocietySettingsMap[K]
  }
}

/**
 * Sets a typed society setting with updater audit tracking.
 */
export async function setSocietySetting<K extends keyof SocietySettingsMap>(
  key: K,
  value: SocietySettingsMap[K],
  updatedById?: string
): Promise<void> {
  const existing = await prisma.societySetting.findUnique({
    where: { key: key as string },
  })

  await prisma.societySetting.upsert({
    where: { key: key as string },
    create: {
      key: key as string,
      value: value as any,
      updatedBy: updatedById,
    },
    update: {
      value: value as any,
      updatedBy: updatedById,
    },
  })

  await recordAuditEvent({
    actorId: updatedById ?? null,
    action: AuditAction.SETTING_CHANGED,
    entityType: 'SocietySetting',
    entityId: key as string,
    outcome: AuditOutcome.SUCCESS,
    beforeState: existing ? { key, value: existing.value } : null,
    afterState: { key, value },
    metadata: { key, updatedById },
  }).catch(() => {})
}
