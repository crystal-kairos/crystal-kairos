import { test, expect } from './support/test'
import { E2E_MEMBERS, E2E_PRODUCTS, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import { getUserByEmail, lagosTodayString, loginAs, withRoleSession } from './support/helpers'

test.describe('Savings plan subscription, first deposit confirmation, and schedule activation', () => {
  test('subscribes to regular savings plan, confirms first deposit, and displays period schedule', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.savings.email)
    const bankRef = `E2E-SAV-${Date.now()}`

    // 1. Member subscribes to a 3-month Regular Monthly savings plan
    await loginAs(page, { email: E2E_MEMBERS.savings.email })
    await page.goto(`/dashboard/${member.id}/savings`)
    await expect(page.getByRole('heading', { name: 'Savings Hub' })).toBeVisible()

    const productCard = page
      .locator('div', { hasText: E2E_PRODUCTS.regularSavingsTitle })
      .filter({ has: page.getByRole('link', { name: 'Choose this plan' }) })
      .last()
    await productCard.getByRole('link', { name: 'Choose this plan' }).click()

    await page.waitForURL('**/savings/new**')
    await page.getByRole('button', { name: /3 months/i }).first().click()
    await page.locator('#frequency').selectOption('MONTHLY')
    await page.locator('#amount').fill('20000')
    await page.getByRole('button', { name: /Subscribe at .* for 3 months/i }).click()

    await page.waitForURL(new RegExp(`/dashboard/${member.id}/savings/[0-9a-f-]+`), {
      timeout: 25_000,
    })
    const planUrl = page.url()

    // D-08: Plan awaits first deposit; schedule does not count until first deposit is confirmed
    await expect(page.getByText('Awaiting first deposit').first()).toBeVisible()
    await expect(page.getByText('Period 2')).toHaveCount(0)

    // 2. Member uploads first deposit receipt
    await page.getByRole('button', { name: 'Upload first deposit' }).click()
    const depositDialog = page.getByRole('dialog', { name: 'Upload your first deposit' })
    await expect(depositDialog).toBeVisible()

    await depositDialog.locator('#dep-amount').fill('20000')
    await depositDialog.locator('#dep-date').fill(lagosTodayString())
    await depositDialog.locator('#dep-ref').fill(bankRef)
    await depositDialog.locator('input[type="file"]').setInputFiles({
      name: 'first-deposit-receipt.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('savings-first-deposit'),
    })
    await depositDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(depositDialog).toBeHidden({ timeout: 25_000 })
    await expect(page.getByText('Under review').first()).toBeVisible()

    // 3. Admin 1 confirms the first deposit in the unified payment review queue
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/verification')
      await adminPage.getByLabel('Search receipts').first().fill(bankRef)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.waitForURL((u) => u.searchParams.get('q') === bankRef, { timeout: 15_000 })
      await expect(adminPage.getByText(bankRef).first()).toBeVisible({ timeout: 15_000 })

      const reviewBtn = adminPage.getByRole('button', { name: 'Review' }).first()
      await expect(reviewBtn).toBeVisible({ timeout: 15_000 })
      await reviewBtn.click()

      const reviewDialog = adminPage.getByRole('dialog')
      await expect(reviewDialog).toBeVisible()
      await reviewDialog.getByRole('button', { name: /Confirm ₦/i }).click()
      await expect(reviewDialog).toBeHidden({ timeout: 25_000 })
    })

    // 4. Member sees the plan is now Active and the 3-month schedule has appeared
    await page.goto(planUrl)
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('₦20,000.00').first()).toBeVisible()
    await expect(page.getByText('Schedule').first()).toBeVisible()
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Not yet paid', { exact: true }).first()).toBeVisible()
  })
})
