import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import { hasPermissionInSet } from '@/lib/authz/permissions'

/**
 * UF-10: member detail mini-dashboard (admin). Pure, client-safe rules.
 *
 * Each overview card appears only when the staff viewer holds one of the matching permissions.
 * `MEMBERS_READ` alone does not open any money card: it lets staff see the member page itself,
 * and the product cards follow the product permissions (as the admin sidebar sections do).
 */

export type MemberOverviewSection = 'wallet' | 'savings' | 'loans' | 'eajo' | 'guarantees' | 'openItems'

export const MEMBER_OVERVIEW_SECTIONS: readonly MemberOverviewSection[] = [
  'wallet',
  'savings',
  'loans',
  'eajo',
  'guarantees',
  'openItems',
]

export const MEMBER_OVERVIEW_SECTION_PERMISSIONS: Record<MemberOverviewSection, readonly AdminPermission[]> = {
  wallet: [
    AdminPermission.TRANSACTIONS_READ,
    AdminPermission.TRANSACTIONS_REVIEW,
    AdminPermission.WALLET_MANAGE,
    AdminPermission.WALLET_WITHDRAWALS_REVIEW,
  ],
  savings: [
    AdminPermission.SAVINGS_READ,
    AdminPermission.SAVINGS_MANAGE,
    AdminPermission.SAVINGS_PAYMENTS_REVIEW,
    AdminPermission.SAVINGS_PAYOUTS_MANAGE,
  ],
  loans: [AdminPermission.LOANS_READ, AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE],
  eajo: [
    AdminPermission.EAJO_READ,
    AdminPermission.EAJO_MANAGE,
    AdminPermission.EAJO_PAYMENTS_REVIEW,
    AdminPermission.EAJO_PAYOUTS_MANAGE,
  ],
  // Shown when the viewer may see either kind of guarantee (see MEMBER_GUARANTEE_TYPE_PERMISSIONS).
  guarantees: [
    AdminPermission.LOANS_READ,
    AdminPermission.GUARANTEES_REVIEW,
    AdminPermission.EAJO_READ,
    AdminPermission.EAJO_MANAGE,
  ],
  // The card is shown when any of its rows is; each row has its own permissions below.
  openItems: [],
}

/** Loan guarantees follow `getMyLoanGuaranteeRequests`; e-ajo guarantees follow the e-ajo read permissions. */
export const MEMBER_GUARANTEE_TYPE_PERMISSIONS: Record<'LOAN' | 'EAJO', readonly AdminPermission[]> = {
  LOAN: [AdminPermission.LOANS_READ, AdminPermission.GUARANTEES_REVIEW],
  EAJO: [AdminPermission.EAJO_READ, AdminPermission.EAJO_MANAGE, AdminPermission.GUARANTEES_REVIEW],
}

export type MemberOpenItemKind = 'receipts' | 'recoveryCases' | 'withdrawals' | 'profileChanges'

export const MEMBER_OPEN_ITEM_PERMISSIONS: Record<MemberOpenItemKind, readonly AdminPermission[]> = {
  receipts: [
    AdminPermission.TRANSACTIONS_READ,
    AdminPermission.TRANSACTIONS_REVIEW,
    AdminPermission.SAVINGS_PAYMENTS_REVIEW,
    AdminPermission.LOANS_REVIEW,
    AdminPermission.EAJO_PAYMENTS_REVIEW,
  ],
  recoveryCases: [AdminPermission.RECOVERY_MANAGE, AdminPermission.RECOVERY_EXECUTE, AdminPermission.PENALTY_WAIVE],
  withdrawals: [AdminPermission.WALLET_WITHDRAWALS_REVIEW, AdminPermission.WALLET_MANAGE],
  profileChanges: [AdminPermission.PROFILE_CHANGES_REVIEW],
}

/** Within the wallet card, the latest money activity uses the transaction-read permissions (as on the member dashboard). */
export const MEMBER_OVERVIEW_ACTIVITY_PERMISSIONS: readonly AdminPermission[] = [
  AdminPermission.TRANSACTIONS_READ,
  AdminPermission.TRANSACTIONS_REVIEW,
  AdminPermission.MEMBERS_READ,
]

/** Guarantee usage records (OQ-22) follow `getGuaranteeUsageRecordsQuery`'s permissions. */
export const MEMBER_OVERVIEW_USAGE_PERMISSIONS: readonly AdminPermission[] = [
  AdminPermission.MEMBERS_READ,
  AdminPermission.RECOVERY_MANAGE,
  AdminPermission.RECOVERY_EXECUTE,
  AdminPermission.PENALTY_WAIVE,
]

/**
 * Who may add, correct or remove a member's old membership number (UF-10). There is no
 * `MEMBERS_EDIT` permission; `MEMBERS_CREATE` is the closest one (it already sets the old number
 * on the new-member form). The OWNER always may.
 */
export const LEGACY_NUMBER_EDIT_PERMISSIONS: readonly AdminPermission[] = [AdminPermission.MEMBERS_CREATE]

/** How many rows each card lists before "View all". */
export const MEMBER_OVERVIEW_LIST_LIMIT = 5

export interface MemberOverviewAccess {
  sections: Record<MemberOverviewSection, boolean>
  openItems: Record<MemberOpenItemKind, boolean>
  activity: boolean
  usageRecords: boolean
  /** Which guarantees the guarantees card lists. */
  guaranteeTypes: Array<'LOAN' | 'EAJO'>
  canEditLegacyNumber: boolean
}

export function resolveMemberOverviewAccess(
  role: UserRole | string | null | undefined,
  permissions: Iterable<AdminPermission>,
): MemberOverviewAccess {
  const granted = new Set(permissions)
  const any = (required: readonly AdminPermission[]) => hasPermissionInSet(role, granted, required, 'ANY')

  const openItems: Record<MemberOpenItemKind, boolean> = {
    receipts: any(MEMBER_OPEN_ITEM_PERMISSIONS.receipts),
    recoveryCases: any(MEMBER_OPEN_ITEM_PERMISSIONS.recoveryCases),
    withdrawals: any(MEMBER_OPEN_ITEM_PERMISSIONS.withdrawals),
    profileChanges: any(MEMBER_OPEN_ITEM_PERMISSIONS.profileChanges),
  }

  const isStaff = role === UserRole.OWNER || role === UserRole.ADMIN
  const sections = {
    wallet: any(MEMBER_OVERVIEW_SECTION_PERMISSIONS.wallet),
    savings: any(MEMBER_OVERVIEW_SECTION_PERMISSIONS.savings),
    loans: any(MEMBER_OVERVIEW_SECTION_PERMISSIONS.loans),
    eajo: any(MEMBER_OVERVIEW_SECTION_PERMISSIONS.eajo),
    guarantees: any(MEMBER_OVERVIEW_SECTION_PERMISSIONS.guarantees),
    openItems: isStaff && Object.values(openItems).some(Boolean),
  }

  return {
    sections,
    openItems,
    activity: sections.wallet && any(MEMBER_OVERVIEW_ACTIVITY_PERMISSIONS),
    usageRecords: sections.guarantees && any(MEMBER_OVERVIEW_USAGE_PERMISSIONS),
    guaranteeTypes: (['LOAN', 'EAJO'] as const).filter((t) => any(MEMBER_GUARANTEE_TYPE_PERMISSIONS[t])),
    canEditLegacyNumber: any(LEGACY_NUMBER_EDIT_PERMISSIONS),
  }
}

/** The earliest of some date-only strings (`YYYY-MM-DD`, which sort as text), or null. */
export function earliestDueDate(dates: ReadonlyArray<string | null | undefined>): string | null {
  let best: string | null = null
  for (const d of dates) {
    if (!d) continue
    if (best === null || d < best) best = d
  }
  return best
}

/**
 * Admin list links filtered to one member. The admin loans and receipt queues search by
 * membership number; the savings plans list searches by username (it has no membership-number
 * search). Falls back to the plain list when there is nothing to search by.
 */
export function memberFilteredHref(
  base: '/admin/loans' | '/admin/savings' | '/admin/verification',
  member: { membershipNumber: string | null; username: string },
): string {
  const q = base === '/admin/savings' ? member.username : member.membershipNumber
  return q ? `${base}?q=${encodeURIComponent(q)}` : base
}
