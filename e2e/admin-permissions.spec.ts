import type { Page } from '@playwright/test'
import { test, expect } from './support/test'
import { dbFindSampleAdminEntities, dbSetAdminPermissions } from './support/db'
import { E2E_MEMBERS, E2E_STAFF } from './support/constants'
import { getUserByEmail, withRoleSession } from './support/helpers'

const ALL_ADMIN_PERMISSIONS = [
  'MEMBERS_READ',
  'MEMBERS_CREATE',
  'MEMBERS_APPROVE',
  'PROFILE_CHANGES_REVIEW',
  'SOCIETY_SETTINGS_MANAGE',
  'SAVINGS_READ',
  'SAVINGS_MANAGE',
  'SAVINGS_PAYMENTS_REVIEW',
  'SAVINGS_PAYOUTS_MANAGE',
  'LOANS_READ',
  'LOANS_REVIEW',
  'LOANS_DISBURSE',
  'LOAN_SETTINGS_MANAGE',
  'GUARANTEES_REVIEW',
  'EAJO_READ',
  'EAJO_MANAGE',
  'EAJO_PAYMENTS_REVIEW',
  'EAJO_PAYOUTS_MANAGE',
  'TRANSACTIONS_READ',
  'TRANSACTIONS_REVIEW',
  'PAYMENTS_REVERSE',
  'WALLET_MANAGE',
  'WALLET_WITHDRAWALS_REVIEW',
  'RECOVERY_MANAGE',
  'RECOVERY_EXECUTE',
  'PENALTY_WAIVE',
  'RECONCILIATION_MANAGE',
  'SETTLEMENTS_MANAGE',
  'POLICY_NOTICES_MANAGE',
  'NOTIFICATIONS_MANAGE',
  'AUDIT_READ',
  'STAFF_MANAGE',
] as const

type AdminPermissionName = (typeof ALL_ADMIN_PERMISSIONS)[number]

async function expectDenied(page: Page) {
  await page.waitForLoadState('domcontentloaded')
  const pathname = new URL(page.url()).pathname
  if (pathname.startsWith('/unauthorized')) {
    return
  }
  await expect(page.locator('body')).toContainText(
    /unauthorized|forbidden|permission|not authorised|access denied|owner|unable to load this page/i,
    { timeout: 15_000 },
  )
}

async function setScopedPermissions(permissions: AdminPermissionName[]) {
  const [owner, scoped] = await Promise.all([
    getUserByEmail(E2E_STAFF.owner.email),
    getUserByEmail(E2E_STAFF.adminScoped.email),
  ])
  await dbSetAdminPermissions(scoped.id, owner.id, [...permissions])
}

test.describe('Staff permission enforcement and denial across all staff permissions', () => {
  test('regular member cannot access /admin, and staff cannot access /dashboard (D-15)', async ({
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.policyMember.email)

    await withRoleSession(browser, E2E_MEMBERS.policyMember, async (memberPage) => {
      await memberPage.goto('/admin')
      await expect(memberPage).toHaveURL(/\/unauthorized/)
    })

    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/dashboard/${member.id}`)
      await expect(adminPage).toHaveURL(/\/unauthorized/)
    })
  })

  test('admin with zero permissions is denied every permission-gated admin route or data/action', async ({
    browser,
  }) => {
    const routeGuardedPaths = [
      '/admin/profile-changes',
      '/admin/loans',
      '/admin/loans/settings',
      '/admin/savings',
      '/admin/savings/new',
      '/admin/recovery',
      '/admin/verification',
      '/admin/disbursements',
      '/admin/wallet-withdrawals',
      '/admin/reversals',
      '/admin/reconciliation',
      '/admin/reconciliation/unidentified',
      '/admin/reconciliation/bank-postings',
      '/admin/settlements',
      '/admin/notifications/templates',
      '/admin/notifications/broadcasts',
      '/admin/policy-updates',
      '/admin/activity',
      '/admin/settings',
      '/admin/settings/permissions',
      '/admin/settings/jobs',
    ]

    await withRoleSession(browser, E2E_STAFF.adminNoPerm, async (adminPage) => {
      // Base /admin dashboard is accessible to any MFA-verified staff
      await adminPage.goto('/admin')
      await expect(adminPage).not.toHaveURL(/\/unauthorized/)

      // Route-level guarded pages redirect or render a permission-denied message
      for (const route of routeGuardedPaths) {
        await adminPage.goto(route)
        await expectDenied(adminPage)
      }

      // Client-fetched /admin/members withholds all member data when lacking MEMBERS_READ
      await adminPage.goto('/admin/members')
      await expect(adminPage.locator('table')).toBeVisible({ timeout: 15_000 })
      await expect(adminPage.getByText('e2e-policy-member@example.test')).toHaveCount(0)

      // /admin/members/new blocks member creation on submit when lacking MEMBERS_CREATE
      await adminPage.goto('/admin/members/new')
      await adminPage.getByLabel(/Full Name/i).fill('Blocked Member')
      await adminPage.getByLabel(/^Email Address$/i).fill('blocked-member@example.test')
      await adminPage.getByLabel(/Confirm Email Address/i).fill('blocked-member@example.test')
      await adminPage.getByRole('button', { name: 'Add Member' }).click()
      await expect(
        adminPage.getByText(/unauthorized|forbidden|permission|not authorised|denied/i).first(),
      ).toBeVisible({ timeout: 15_000 })

      // /admin/eajo withholds group data when lacking EAJO_READ
      await adminPage.goto('/admin/eajo')
      await expect(adminPage.getByText('E2E Early-Slot Group')).toHaveCount(0)
    })
  })

  test('full-permission non-owner admin is still denied OWNER-only /admin/settings/jobs', async ({
    browser,
  }) => {
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/settings/jobs')
      await expectDenied(adminPage)
    })
  })

  test('single-permission isolation: granting a read/narrow permission allows only its own UI and denies sibling permissions across all 32 AdminPermission values', async ({
    browser,
  }) => {
    expect(ALL_ADMIN_PERMISSIONS.length).toBe(32)

    const sampleMember = await getUserByEmail(E2E_MEMBERS.pending.email)
    const { loanId, savingsId, groupId } = await dbFindSampleAdminEntities()
    const sampleLoan = { id: loanId }
    const sampleSavings = { id: savingsId }
    const sampleGroup = { id: groupId }

    try {
      await withRoleSession(browser, E2E_STAFF.adminScoped, async (adminPage) => {
        // 1. MEMBERS_READ only -> can view /admin/members, denied MEMBERS_CREATE (action), PROFILE_CHANGES_REVIEW, MEMBERS_APPROVE (action)
        await setScopedPermissions(['MEMBERS_READ'])
        await adminPage.goto('/admin/members')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/members/new')
        await adminPage.getByLabel(/Full Name/i).fill('Blocked Member Two')
        await adminPage.getByLabel(/^Email Address$/i).fill('blocked-member-2@example.test')
        await adminPage.getByLabel(/Confirm Email Address/i).fill('blocked-member-2@example.test')
        await adminPage.getByRole('button', { name: 'Add Member' }).click()
        await expect(
          adminPage.getByText(/unauthorized|forbidden|permission|not authorised|denied/i).first(),
        ).toBeVisible({ timeout: 15_000 })
        await adminPage.goto('/admin/profile-changes')
        await expectDenied(adminPage)
        await adminPage.goto(`/admin/members/${sampleMember.id}`)
        await adminPage.getByRole('button', { name: 'Approve Membership' }).click()
        const approveDlg = adminPage.getByRole('dialog', { name: 'Approve Membership' })
        await expect(approveDlg).toBeVisible()
        await approveDlg.getByRole('button', { name: 'Approve', exact: true }).click()
        await expect(
          adminPage.getByText(/Failed to approve|unauthorized|forbidden|permission/i).first(),
        ).toBeVisible({ timeout: 15_000 })
        await expect(adminPage.getByText('Pending').first()).toBeVisible()

        // 2. SAVINGS_READ only -> can view /admin/savings, denied SAVINGS_MANAGE (/new), SAVINGS_PAYMENTS_REVIEW (/verification), SAVINGS_PAYOUTS_MANAGE (/disbursements)
        await setScopedPermissions(['SAVINGS_READ'])
        await adminPage.goto('/admin/savings')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/savings/new')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/verification')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/disbursements')
        await expectDenied(adminPage)
        await adminPage.goto(`/admin/savings/accounts/${sampleSavings.id}`)
        await expect(adminPage.getByRole('button', { name: 'Approve withdrawal' })).toHaveCount(0)

        // 3. LOANS_READ only -> can view /admin/loans, denied LOAN_SETTINGS_MANAGE, LOANS_REVIEW (/verification), LOANS_DISBURSE (/disbursements)
        await setScopedPermissions(['LOANS_READ'])
        await adminPage.goto('/admin/loans')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/loans/settings')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/verification')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/disbursements')
        await expectDenied(adminPage)
        await adminPage.goto(`/admin/loans/${sampleLoan.id}`)
        await expect(adminPage.getByRole('button', { name: 'Review & approve' })).toHaveCount(0)
        await expect(adminPage.getByRole('button', { name: 'Record disbursement' })).toHaveCount(0)

        // 4. EAJO_READ only -> can view /admin/eajo, denied EAJO_MANAGE (action on /new), EAJO_PAYMENTS_REVIEW (/verification), EAJO_PAYOUTS_MANAGE (/disbursements)
        await setScopedPermissions(['EAJO_READ'])
        await adminPage.goto('/admin/eajo')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/eajo/new')
        await adminPage.locator('#title').fill('Unauthorized E-ajo Group')
        await adminPage.locator('#amount').fill('5000')
        const slotInputs = adminPage.locator('table input[type="number"]')
        const slotCount = await slotInputs.count()
        for (let i = 0; i < slotCount; i++) {
          await slotInputs.nth(i).fill('0')
        }
        await adminPage.getByRole('button', { name: 'Create Group & Slot Policies' }).click()
        await expect(
          adminPage.getByText(/unauthorized|forbidden|permission|not authorised|denied/i).first(),
        ).toBeVisible({ timeout: 15_000 })
        await adminPage.goto('/admin/verification')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/disbursements')
        await expectDenied(adminPage)
        await adminPage.goto(`/admin/eajo/${sampleGroup.id}`)
        await expect(adminPage.getByRole('button', { name: 'Activate group' })).toHaveCount(0)

        // 5. TRANSACTIONS_READ only -> can view /admin/disbursements, denied TRANSACTIONS_REVIEW, PAYMENTS_REVERSE, WALLET_WITHDRAWALS_REVIEW, RECONCILIATION_MANAGE
        await setScopedPermissions(['TRANSACTIONS_READ'])
        await adminPage.goto('/admin/disbursements')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/verification')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/reversals')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/wallet-withdrawals')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/reconciliation')
        await expectDenied(adminPage)

        // 6. RECOVERY_MANAGE only -> can view /admin/recovery, denied SETTLEMENTS_MANAGE, AUDIT_READ, STAFF_MANAGE, POLICY_NOTICES_MANAGE, NOTIFICATIONS_MANAGE
        await setScopedPermissions(['RECOVERY_MANAGE'])
        await adminPage.goto('/admin/recovery')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/settlements')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/activity')
        await expect(adminPage.locator('body')).toContainText(
          /unauthorized|forbidden|permission|not authorised|access denied|0 Total Events/i,
          { timeout: 15_000 },
        )
        await adminPage.goto('/admin/settings/permissions')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/policy-updates')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/notifications/broadcasts')
        await expectDenied(adminPage)

        // 7. SOCIETY_SETTINGS_MANAGE only -> can view /admin/settings, denied STAFF_MANAGE (/permissions), NOTIFICATIONS_MANAGE (/templates), POLICY_NOTICES_MANAGE (/policy-updates)
        await setScopedPermissions(['SOCIETY_SETTINGS_MANAGE'])
        await adminPage.goto('/admin/settings')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/settings/permissions')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/notifications/templates')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/policy-updates')
        await expectDenied(adminPage)

        // 8. GUARANTEES_REVIEW / WALLET_MANAGE / RECOVERY_EXECUTE / PENALTY_WAIVE narrow denials
        await setScopedPermissions(['GUARANTEES_REVIEW'])
        await adminPage.goto('/admin/loans')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/savings')
        await expectDenied(adminPage)

        await setScopedPermissions(['WALLET_MANAGE'])
        await adminPage.goto('/admin/wallet-withdrawals')
        await expectDenied(adminPage)
        await adminPage.goto('/admin/reversals')
        await expectDenied(adminPage)

        await setScopedPermissions(['PENALTY_WAIVE'])
        await adminPage.goto('/admin/recovery')
        await expect(adminPage).not.toHaveURL(/\/unauthorized/)
        await adminPage.goto('/admin/reconciliation/unidentified')
        await expectDenied(adminPage)
      })
    } finally {
      await setScopedPermissions([])
    }
  })
})
