import { test, expect } from './support/test'
import { dbFindSavingsProductByTitle } from './support/db'
import { E2E_MEMBERS, E2E_PASSWORD, E2E_PRODUCTS, E2E_STAFF } from './support/constants'
import {
  clearMockEmails,
  getUserByEmail,
  loginAs,
  waitForMockEmail,
  withRoleSession,
} from './support/helpers'

test.describe('Member registration, pending access, and approval', () => {
  test('registers with skipped steps, admin approves, member sets password and signs in', async ({
    page,
    browser,
  }) => {
    await clearMockEmails()
    const stamp = Date.now()
    const newEmail = `e2e-reg-${stamp}@example.test`
    const newPhone = `+234808${String(stamp).slice(-7)}`
    const fullName = `E2E Registrant ${String(stamp).slice(-4)}`

    // 1. Register on /register — complete Step 1, skip Steps 2 & 3, finish early
    await page.goto('/register', { waitUntil: 'networkidle' })
    const nameInput = page.getByPlaceholder('Full Name')
    await nameInput.fill(fullName)
    await page.getByPlaceholder('Email').fill(newEmail)
    await page.getByPlaceholder('Phone Number').fill(newPhone)
    await page.getByPlaceholder('Address').fill('25 Marina Street, Lagos Island, Lagos')
    await page.getByPlaceholder('Occupation').fill('Product Designer')
    // UF-02: gender and date of birth have no defaults; the calendar only offers adults' dates.
    await page.getByRole('combobox', { name: 'Gender' }).click()
    await page.getByRole('option', { name: 'Female' }).click()
    await page.getByRole('button', { name: 'Date of Birth' }).click()
    await page.locator('[role="grid"] button:not([disabled])').first().click()
    await expect(page.getByRole('button', { name: 'Date of Birth' })).toHaveText(/\d{2}\/\d{2}\/\d{4}/)
    if ((await nameInput.inputValue()) !== fullName) {
      await nameInput.fill(fullName)
    }
    await expect(nameInput).toHaveValue(fullName)
    await page.getByRole('button', { name: 'Continue' }).click()

    // Step 2: Banking Details -> Skip
    await expect(page.getByRole('button', { name: 'Skip this step' })).toBeVisible()
    await page.getByRole('button', { name: 'Skip this step' }).click()

    // Step 3: Next of Kin -> Skip
    await expect(page.getByRole('button', { name: 'Skip this step' })).toBeVisible()
    await page.getByRole('button', { name: 'Skip this step' }).click()

    // Step 4: Complete profile later (skipping remaining optional steps)
    await expect(page.getByRole('button', { name: 'Complete profile later' })).toBeVisible()
    await page.getByRole('button', { name: 'Complete profile later' }).click()

    await page.waitForURL('**/register/success', { timeout: 25_000 })
    await expect(page.getByRole('heading', { name: /Congratulations/i })).toBeVisible()

    // Look up the newly registered user by email (no hardcoded IDs)
    const createdUser = await getUserByEmail(newEmail)

    // 2. Admin 1 approves the membership application
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/members/${createdUser.id}`)
      await expect(adminPage.getByRole('heading', { name: fullName })).toBeVisible()
      await adminPage.getByRole('button', { name: 'Approve Membership' }).click()

      const dialog = adminPage.getByRole('dialog', { name: 'Approve Membership' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Approve', exact: true }).click()

      await expect(adminPage.getByText('Approved').first()).toBeVisible({ timeout: 20_000 })
    })

    // 3. Extract the one-time set-password link from the captured Resend email
    const approvalEmail = await waitForMockEmail(
      (mail) =>
        mail.to.some((addr) => addr.toLowerCase() === newEmail.toLowerCase()) &&
        mail.html.includes('/set-password?token='),
    )
    const linkMatch = approvalEmail.html.match(/\/set-password\?token=[A-Za-z0-9._-]+/)
    expect(linkMatch).not.toBeNull()

    // 4. Visit /set-password, set password, and sign in as the approved member
    await page.goto(linkMatch![0])
    await expect(page.getByText('Set Your Password', { exact: true })).toBeVisible()
    await page.getByPlaceholder('Password', { exact: true }).fill(E2E_PASSWORD)
    await page.getByPlaceholder('Confirm Password', { exact: true }).fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Submit' }).click()

    await page.waitForURL('**/login**', { timeout: 20_000 })
    await loginAs(page, { email: newEmail, password: E2E_PASSWORD })
    await expect(page).toHaveURL(new RegExp(`/dashboard/${createdUser.id}`))
  })

  test('pending member can sign in to view status but is blocked from financial products', async ({
    page,
  }) => {
    const pendingUser = await getUserByEmail(E2E_MEMBERS.pending.email)
    const regularProduct = await dbFindSavingsProductByTitle(E2E_PRODUCTS.regularSavingsTitle)

    await loginAs(page, { email: E2E_MEMBERS.pending.email })
    await expect(page).toHaveURL(new RegExp(`/dashboard/${pendingUser.id}`))
    await expect(page.getByText('Membership Review Pending')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Profile Completion Status' }).first()).toBeVisible()

    // Attempting to subscribe to a savings plan while pending/incomplete is rejected on the server
    await page.goto(
      `/dashboard/${pendingUser.id}/savings/new?type=${regularProduct.type}&productId=${regularProduct.id}`,
    )
    const amountInput = page.locator('#amount')
    if (await amountInput.isVisible().catch(() => false)) {
      await amountInput.fill('10000')
      await page.getByRole('button', { name: /Subscribe at/i }).click()
      await expect(page).toHaveURL(/\/savings\/new/)
      await expect(
        page.getByText(/approved|complete your profile|eligible|pending/i).first(),
      ).toBeVisible({ timeout: 15_000 })
    } else {
      // Blocked directly at the page gate
      await expect(
        page.getByText(/approved|complete your profile|pending|eligible/i).first(),
      ).toBeVisible()
    }
  })
})
