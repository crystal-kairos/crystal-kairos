/**
 * Notification event catalogue (P4-02).
 *
 * Every event says who may receive it (`audience`) and on which channels it is delivered by
 * default. A notification row always belongs to exactly one recipient and one channel; the
 * service drops recipients that do not match the audience (D-15: staff are never members).
 *
 * - MEMBER: only member accounts (role USER). In-app links point into /dashboard/<memberId>/…
 * - STAFF:  only OWNER/ADMIN accounts. In-app links point into /admin/…
 * - ANY:    any account (account-security events). Links point to /security.
 */
import { NotificationChannel, NotificationEventType } from '@/generated/prisma/enums'

export type NotificationAudience = 'MEMBER' | 'STAFF' | 'ANY'

export interface NotificationCatalogueEntry {
  audience: NotificationAudience
  channels: readonly NotificationChannel[]
  /** Short label used in the in-app list and in email footers. */
  label: string
  /** Delivered even when the recipient account is deactivated (e.g. the deactivation notice). */
  allowInactiveRecipient?: boolean
}

const BOTH = [NotificationChannel.IN_APP, NotificationChannel.EMAIL] as const
const IN_APP_ONLY = [NotificationChannel.IN_APP] as const
const EMAIL_ONLY = [NotificationChannel.EMAIL] as const

export const NOTIFICATION_CATALOGUE: Record<NotificationEventType, NotificationCatalogueEntry> = {
  // Membership (P1)
  MEMBER_REGISTERED: { audience: 'ANY', channels: BOTH, label: 'Membership' },
  MEMBERSHIP_APPROVED: { audience: 'MEMBER', channels: EMAIL_ONLY, label: 'Membership' },
  MEMBERSHIP_REJECTED: { audience: 'MEMBER', channels: EMAIL_ONLY, label: 'Membership' },
  MEMBERSHIP_EXPIRED: { audience: 'MEMBER', channels: BOTH, label: 'Membership' },
  PASSWORD_SET: { audience: 'ANY', channels: EMAIL_ONLY, label: 'Account' },
  CUSTOM: { audience: 'ANY', channels: EMAIL_ONLY, label: 'Message' },

  // Profile changes (P3-02B)
  PROFILE_CHANGE_REQUESTED: { audience: 'STAFF', channels: IN_APP_ONLY, label: 'Profile change' },
  PROFILE_CHANGE_DECIDED: { audience: 'MEMBER', channels: BOTH, label: 'Profile change' },

  // Guarantees (P2-05, P3-04, P3-05)
  GUARANTOR_CONSENT_REQUESTED: { audience: 'MEMBER', channels: BOTH, label: 'Guarantee' },
  GUARANTOR_RECONSENT_REQUESTED: { audience: 'MEMBER', channels: BOTH, label: 'Guarantee' },
  GUARANTOR_DECISION: { audience: 'MEMBER', channels: BOTH, label: 'Guarantee' },

  // Receipts and payments (P2-07, P3-07)
  // OQ-31 (owner-confirmed): staff get new receipts in-app only (one email per receipt would flood inboxes);
  // members get every decision on their receipt in-app and by email.
  RECEIPT_SUBMITTED: { audience: 'STAFF', channels: IN_APP_ONLY, label: 'Receipt' },
  PAYMENT_CONFIRMED: { audience: 'MEMBER', channels: BOTH, label: 'Payment' },
  PAYMENT_REJECTED: { audience: 'MEMBER', channels: BOTH, label: 'Payment' },
  PAYMENT_VALUE_DATE_CHANGED: { audience: 'MEMBER', channels: BOTH, label: 'Payment' },
  PAYMENT_REVIEW_OVERDUE: { audience: 'STAFF', channels: BOTH, label: 'Receipt review' },

  // Schedules and lateness (P3-06; due reminders are sent by P4-04)
  DUE_DATE_UPCOMING: { audience: 'MEMBER', channels: BOTH, label: 'Reminder' },
  PENALTY_CHARGED: { audience: 'MEMBER', channels: BOTH, label: 'Penalty' },
  PENALTY_WAIVED: { audience: 'MEMBER', channels: BOTH, label: 'Penalty' },
  REVIEW_SHIELD_APPLIED: { audience: 'MEMBER', channels: IN_APP_ONLY, label: 'Receipt' },
  REVIEW_SHIELD_LIFTED: { audience: 'MEMBER', channels: BOTH, label: 'Receipt' },

  // Loans (P3-04)
  LOAN_APPLICATION_DECIDED: { audience: 'MEMBER', channels: BOTH, label: 'Loan' },
  LOAN_OFFER_READY: { audience: 'MEMBER', channels: BOTH, label: 'Loan' },
  LOAN_OFFER_EXPIRED: { audience: 'MEMBER', channels: BOTH, label: 'Loan' },

  // Payouts (loans, savings withdrawals)
  PAYOUT_SCHEDULED: { audience: 'MEMBER', channels: BOTH, label: 'Payout' },
  PAYOUT_DISBURSED: { audience: 'MEMBER', channels: BOTH, label: 'Payout' },

  // Savings (P3-03)
  SAVINGS_MATURED: { audience: 'MEMBER', channels: BOTH, label: 'Savings' },
  SAVINGS_PLAN_EXPIRING: { audience: 'MEMBER', channels: BOTH, label: 'Savings' },
  SAVINGS_PLAN_CANCELLED: { audience: 'MEMBER', channels: BOTH, label: 'Savings' },

  // Recovery (P3-06B)
  RECOVERY_CASE_OPENED: { audience: 'STAFF', channels: BOTH, label: 'Recovery' },
  RECOVERY_FINAL_NOTICE: { audience: 'MEMBER', channels: BOTH, label: 'Final notice' },
  RECOVERY_EXECUTED: { audience: 'MEMBER', channels: BOTH, label: 'Recovery' },

  // Wallet withdrawals (P3-08). REQUESTED goes to the member (acknowledgement) and to staff.
  WALLET_WITHDRAWAL_REQUESTED: { audience: 'ANY', channels: IN_APP_ONLY, label: 'Wallet withdrawal' },
  WALLET_WITHDRAWAL_APPROVED: { audience: 'MEMBER', channels: BOTH, label: 'Wallet withdrawal' },
  WALLET_WITHDRAWAL_PAID: { audience: 'MEMBER', channels: BOTH, label: 'Wallet withdrawal' },
  WALLET_WITHDRAWAL_REJECTED: { audience: 'MEMBER', channels: BOTH, label: 'Wallet withdrawal' },

  // E-ajo (P3-05)
  EAJO_APPLICATION_DECIDED: { audience: 'MEMBER', channels: BOTH, label: 'E-ajo' },
  EAJO_PARTICIPANT_CANCELLED: { audience: 'MEMBER', channels: BOTH, label: 'E-ajo' },
  EAJO_PAYOUT_ELIGIBLE: { audience: 'ANY', channels: BOTH, label: 'E-ajo payout' },
  EAJO_PAYOUT_APPROVED: { audience: 'MEMBER', channels: BOTH, label: 'E-ajo payout' },
  EAJO_PAYOUT_PAID: { audience: 'MEMBER', channels: BOTH, label: 'E-ajo payout' },

  // Later steps fire these (catalogue entries are defined here so they share the audience rules)
  UNIDENTIFIED_DEPOSIT_AGEING: { audience: 'STAFF', channels: BOTH, label: 'Reconciliation' }, // P3-10
  REVERSAL_PERFORMED: { audience: 'MEMBER', channels: BOTH, label: 'Payment' },
  SETTLEMENT_CASE_ACTION: { audience: 'STAFF', channels: BOTH, label: 'Settlement' }, // P3-11
  POLICY_UPDATE: { audience: 'MEMBER', channels: BOTH, label: 'Policy update' }, // P4-07
  ADMIN_BROADCAST: { audience: 'MEMBER', channels: BOTH, label: 'Announcement' }, // P4-05
  BANK_POLICY_CHANGED: { audience: 'MEMBER', channels: BOTH, label: 'Bank policy' }, // UF-09

  // Account
  MEMBER_DEACTIVATED: { audience: 'MEMBER', channels: EMAIL_ONLY, label: 'Account', allowInactiveRecipient: true },
  MEMBER_REACTIVATED: { audience: 'MEMBER', channels: BOTH, label: 'Account' },
  ACCOUNT_LOCKED: { audience: 'ANY', channels: EMAIL_ONLY, label: 'Security', allowInactiveRecipient: true },
  ACCOUNT_UNLOCKED: { audience: 'ANY', channels: BOTH, label: 'Security' },
  MFA_ENROLLED: { audience: 'ANY', channels: BOTH, label: 'Security' },
  MFA_RESET: { audience: 'ANY', channels: BOTH, label: 'Security' },
  SIGNED_OUT_EVERYWHERE: { audience: 'ANY', channels: BOTH, label: 'Security' }, // OQ-42
}

export function getCatalogueEntry(event: NotificationEventType): NotificationCatalogueEntry {
  return NOTIFICATION_CATALOGUE[event]
}
