import { test, expect } from '@playwright/test'
import { dbFindEAjoGroupByTitle } from './support/db'
import { E2E_MEMBERS, E2E_PRODUCTS, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import { getUserByEmail, lagosTodayString, loginAs, withRoleSession } from './support/helpers'

test.describe('E-ajo slot selection, contribution, payout eligibility, and early-slot payout', () => {
  test('selects slot 1 -> guarantor consents -> admin approves & activates -> contribution confirmed -> dual-control early-slot payout', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.eajoMember.email)
    const guarantor = await getUserByEmail(E2E_MEMBERS.eajoGuarantor.email)
    const group = await dbFindEAjoGroupByTitle(E2E_PRODUCTS.eajoGroupTitle)
    const today = lagosTodayString()
    const contribRef = `E2E-AJO-M1-${Date.now()}`
    const payoutRef = `E2E-AJO-PAYOUT-${Date.now()}`

    // 1. Member selects Slot 01 (early slot with 6% penalty) and submits application
    await loginAs(page, { email: E2E_MEMBERS.eajoMember.email })
    await page.goto(`/dashboard/${member.id}/eajo`)
    await expect(page.getByRole('heading', { name: 'E-ajo' })).toBeVisible()

    const groupCard = page
      .locator('div', { hasText: group.title })
      .filter({ has: page.getByRole('link', { name: 'Choose a slot' }) })
      .last()
    await groupCard.getByRole('link', { name: 'Choose a slot' }).click()

    await page.waitForURL(`**/eajo/new?groupId=${group.id}`)
    await page.getByRole('button', { name: /01/ }).first().click()
    await expect(page.getByText('Early-slot penalty')).toBeVisible()
    await expect(page.getByText('Your net payout')).toBeVisible()

    await page.locator('#guarantorEmail').fill(E2E_MEMBERS.eajoGuarantor.email)
    await page.getByRole('checkbox').first().click()
    await page.getByRole('button', { name: 'Submit application' }).click()

    await page.waitForURL(new RegExp(`/dashboard/${member.id}/eajo`), { timeout: 25_000 })

    // 2. Guarantor accepts the e-ajo guarantee request
    await withRoleSession(browser, E2E_MEMBERS.eajoGuarantor, async (gPage) => {
      await gPage.goto(`/dashboard/${guarantor.id}/guarantees`)
      await expect(
        gPage.getByText('E-ajo requests waiting for your decision').first(),
      ).toBeVisible({
        timeout: 15_000,
      })
      await gPage.getByRole('button', { name: 'Accept', exact: true }).first().click()
      await expect(gPage.getByText('E-ajo places you guarantee').first()).toBeVisible({
        timeout: 20_000,
      })
    })

    // 3. Admin 1 approves the participant and activates the group
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/eajo/${group.id}`)
      const row = adminPage.locator('tr', { hasText: E2E_MEMBERS.eajoMember.name }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(adminPage.getByText('Application approved.')).toBeVisible({ timeout: 20_000 })

      await adminPage.getByRole('button', { name: 'Activate group' }).click()
      const actDialog = adminPage.getByRole('dialog', { name: 'Activate group' })
      await expect(actDialog).toBeVisible()
      await actDialog.locator('#dlg-date').fill(today)
      await actDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(actDialog).toBeHidden({ timeout: 25_000 })
    })

    // 4. Member uploads Month 1 contribution receipt
    await page.goto(`/dashboard/${member.id}/eajo`)
    await expect(page.getByRole('button', { name: 'Upload contribution receipt' }).first()).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('button', { name: 'Upload contribution receipt' }).first().click()

    const contribDialog = page.getByRole('dialog', { name: 'Upload contribution receipt' })
    await expect(contribDialog).toBeVisible()
    await contribDialog.locator('#ajo-amount').fill('10000')
    await contribDialog.locator('#ajo-paidon').fill(today)
    await contribDialog.locator('#ajo-ref').fill(contribRef)
    await contribDialog.locator('#ajo-file').setInputFiles({
      name: 'eajo-month1.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('eajo-m1'),
    })
    await contribDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(contribDialog.getByText(/submitted/i)).toBeVisible({ timeout: 25_000 })
    await contribDialog.getByRole('button', { name: 'Close' }).last().click()

    // 5. Admin 1 confirms the contribution receipt -> Slot 1 becomes Eligible -> Admin 1 approves payout
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/eajo/${group.id}`)
      const confirmBtn = adminPage
        .locator('tr', { hasText: contribRef })
        .getByRole('button', { name: 'Confirm' })
        .first()
      await expect(confirmBtn).toBeVisible({ timeout: 15_000 })
      await confirmBtn.click()

      const confirmDialog = adminPage.getByRole('dialog', { name: /Confirm receipt/i })
      await expect(confirmDialog).toBeVisible()
      await confirmDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(confirmDialog).toBeHidden({ timeout: 25_000 })

      // Slot 1 contribution is paid -> payout becomes eligible
      const memberRow = adminPage.locator('tr', { hasText: E2E_MEMBERS.eajoMember.name }).first()
      await expect(memberRow.getByRole('button', { name: 'Approve payout' })).toBeVisible({
        timeout: 20_000,
      })
      await memberRow.getByRole('button', { name: 'Approve payout' }).click()
      await expect(adminPage.getByText(/Payout approved/i)).toBeVisible({ timeout: 20_000 })
    })

    // 6. Admin 2 (dual control!) records the early-slot payout transfer
    await withRoleSession(browser, E2E_STAFF.admin2, async (adminPage) => {
      await adminPage.goto(`/admin/eajo/${group.id}`)
      const memberRow = adminPage.locator('tr', { hasText: E2E_MEMBERS.eajoMember.name }).first()
      await expect(memberRow.getByRole('button', { name: 'Record payment' })).toBeVisible({
        timeout: 15_000,
      })
      await memberRow.getByRole('button', { name: 'Record payment' }).click()

      const payDialog = adminPage.getByRole('dialog', { name: 'Record payout transfer' })
      await expect(payDialog).toBeVisible()
      await payDialog.locator('#dlg-date').fill(today)
      await payDialog.locator('#dlg-ref').fill(payoutRef)
      await payDialog.locator('#dlg-ev').setInputFiles({
        name: 'eajo-payout-slip.png',
        mimeType: 'image/png',
        buffer: createTinyPngBuffer('eajo-payout'),
      })
      await payDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(payDialog).toBeHidden({ timeout: 25_000 })
      await expect(adminPage.getByText('Payout recorded as paid.')).toBeVisible({ timeout: 20_000 })
    })

    // 7. Member sees payout Paid on their E-ajo dashboard
    await page.goto(`/dashboard/${member.id}/eajo`)
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  })
})
