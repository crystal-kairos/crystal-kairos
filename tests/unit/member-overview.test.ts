import { describe, expect, it } from 'vitest'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import {
  earliestDueDate,
  memberFilteredHref,
  MEMBER_OVERVIEW_SECTIONS,
  resolveMemberOverviewAccess,
} from '@/lib/domain/member-overview'
import { getSocietySettingField } from '@/lib/domain/society-settings-fields'
import { DEFAULT_SOCIETY_SETTINGS } from '@/lib/services/society-settings.service'

const P = AdminPermission

describe('UF-10 member overview access', () => {
  it('gives the OWNER every card, activity, usage records, both guarantee kinds and the old-number editor', () => {
    const a = resolveMemberOverviewAccess(UserRole.OWNER, [])
    for (const s of MEMBER_OVERVIEW_SECTIONS) expect(a.sections[s]).toBe(true)
    expect(a.activity).toBe(true)
    expect(a.usageRecords).toBe(true)
    expect(a.guaranteeTypes).toEqual(['LOAN', 'EAJO'])
    expect(a.canEditLegacyNumber).toBe(true)
  })

  it('shows no money card to staff who only hold MEMBERS_READ', () => {
    const a = resolveMemberOverviewAccess(UserRole.ADMIN, [P.MEMBERS_READ])
    for (const s of MEMBER_OVERVIEW_SECTIONS) expect(a.sections[s]).toBe(false)
    expect(a.canEditLegacyNumber).toBe(false)
  })

  it('opens only the matching product cards', () => {
    const loans = resolveMemberOverviewAccess(UserRole.ADMIN, [P.MEMBERS_READ, P.LOANS_READ])
    expect(loans.sections).toMatchObject({ loans: true, savings: false, wallet: false, eajo: false, guarantees: true, openItems: false })
    expect(loans.guaranteeTypes).toEqual(['LOAN'])
    // MEMBERS_READ also allows the OQ-22 usage records (as getGuaranteeUsageRecordsQuery does).
    expect(loans.usageRecords).toBe(true)

    const eajo = resolveMemberOverviewAccess(UserRole.ADMIN, [P.EAJO_READ])
    expect(eajo.sections).toMatchObject({ eajo: true, loans: false, guarantees: true })
    expect(eajo.guaranteeTypes).toEqual(['EAJO'])
    expect(eajo.usageRecords).toBe(false)

    const savings = resolveMemberOverviewAccess(UserRole.ADMIN, [P.SAVINGS_PAYOUTS_MANAGE])
    expect(savings.sections).toMatchObject({ savings: true, loans: false, guarantees: false })
  })

  it('shows wallet balances to withdrawal reviewers but money activity only with transaction read', () => {
    const reviewer = resolveMemberOverviewAccess(UserRole.ADMIN, [P.WALLET_WITHDRAWALS_REVIEW])
    expect(reviewer.sections.wallet).toBe(true)
    expect(reviewer.activity).toBe(false)
    expect(reviewer.openItems.withdrawals).toBe(true)
    expect(reviewer.sections.openItems).toBe(true)

    const reader = resolveMemberOverviewAccess(UserRole.ADMIN, [P.TRANSACTIONS_READ])
    expect(reader.sections.wallet).toBe(true)
    expect(reader.activity).toBe(true)
    expect(reader.openItems.receipts).toBe(true)
  })

  it('builds the open-items card from the rows the viewer may see', () => {
    const a = resolveMemberOverviewAccess(UserRole.ADMIN, [P.PROFILE_CHANGES_REVIEW, P.RECOVERY_MANAGE])
    expect(a.sections.openItems).toBe(true)
    expect(a.openItems).toEqual({ receipts: false, recoveryCases: true, withdrawals: false, profileChanges: true })
  })

  it('lets MEMBERS_CREATE edit the old number (no MEMBERS_EDIT permission exists)', () => {
    expect(resolveMemberOverviewAccess(UserRole.ADMIN, [P.MEMBERS_CREATE]).canEditLegacyNumber).toBe(true)
    expect(resolveMemberOverviewAccess(UserRole.ADMIN, [P.MEMBERS_APPROVE]).canEditLegacyNumber).toBe(false)
  })

  it('gives members (USER) nothing', () => {
    const a = resolveMemberOverviewAccess(UserRole.USER, Object.values(P))
    for (const s of MEMBER_OVERVIEW_SECTIONS) expect(a.sections[s]).toBe(false)
    expect(a.canEditLegacyNumber).toBe(false)
  })
})

describe('UF-10 member overview helpers', () => {
  it('earliestDueDate picks the earliest date-only string and ignores blanks', () => {
    expect(earliestDueDate(['2026-12-20', null, '2026-11-05', undefined, '2027-01-01'])).toBe('2026-11-05')
    expect(earliestDueDate([])).toBeNull()
    expect(earliestDueDate([null])).toBeNull()
  })

  it('memberFilteredHref links each admin list to the member', () => {
    const m = { membershipNumber: 'CK-000042', username: 'ada-lovelace' }
    expect(memberFilteredHref('/admin/loans', m)).toBe('/admin/loans?q=CK-000042')
    expect(memberFilteredHref('/admin/verification', m)).toBe('/admin/verification?q=CK-000042')
    expect(memberFilteredHref('/admin/savings', m)).toBe('/admin/savings?q=ada-lovelace')
    expect(memberFilteredHref('/admin/loans', { membershipNumber: null, username: 'x' })).toBe('/admin/loans')
    expect(memberFilteredHref('/admin/savings', { membershipNumber: null, username: 'a b&c' })).toBe('/admin/savings?q=a%20b%26c')
  })
})

describe('UF-10 society setting showLegacyMembershipNumber', () => {
  it('is registered in the Membership section with the service default (true)', () => {
    const field = getSocietySettingField('showLegacyMembershipNumber')
    expect(field).toBeDefined()
    expect(field?.type).toBe('boolean')
    expect(field?.section).toBe('membership')
    expect(field?.defaultValue).toBe(true)
    expect(DEFAULT_SOCIETY_SETTINGS.showLegacyMembershipNumber).toBe(true)
  })
})
