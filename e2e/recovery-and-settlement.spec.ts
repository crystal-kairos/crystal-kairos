import { test, expect } from '@playwright/test'
import { dbFindRecoveryCaseByBorrower, dbUpdateRecoveryNoticeDeadline } from './support/db'
import { E2E_CRON_SECRET, E2E_MEMBERS, E2E_PASSWORD, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import {
  completeStepUp,
  getUserByEmail,
  lagosOffsetDateString,
  lagosTodayString,
  withRoleSession,
} from './support/helpers'

test.describe('Overdue recovery waterfall and member settlement case', () => {
  test('cron endpoint rejects missing/bad secret, opens overdue recovery case -> final notice -> dual-control execution', async ({
    request,
    browser,
  }) => {
    const debtor = await getUserByEmail(E2E_MEMBERS.recoveryDebtor.email)

    // 1. Verify /api/cron/run enforces CRON_SECRET
    const unauthRes = await request.post('/api/cron/run', { data: { job: 'recovery-cases' } })
    expect(unauthRes.status()).toBe(401)
    const badRes = await request.post('/api/cron/run', {
      headers: { Authorization: 'Bearer wrong-secret-value-00000000000000000000' },
      data: { job: 'recovery-cases' },
    })
    expect(badRes.status()).toBe(403)

    // 2. Run daily penalties + recovery-cases jobs via the real scheduler endpoint
    const penRes = await request.post('/api/cron/run', {
      headers: { Authorization: `Bearer ${E2E_CRON_SECRET}` },
      data: { job: 'penalties', force: true },
    })
    expect(penRes.status()).toBe(200)

    const openRes = await request.post('/api/cron/run', {
      headers: { Authorization: `Bearer ${E2E_CRON_SECRET}` },
      data: { job: 'recovery-cases', force: true },
    })
    expect(openRes.status()).toBe(200)

    const recoveryCase = await dbFindRecoveryCaseByBorrower(debtor.id)

    // 3. Admin 1 opens the case and issues the final notice
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/recovery/${recoveryCase.id}`)
      await expect(adminPage.getByRole('button', { name: 'Issue final notice' })).toBeVisible({
        timeout: 15_000,
      })
      await adminPage.getByRole('button', { name: 'Issue final notice' }).click()
      await expect(adminPage.getByText(/Notice issued/i).first()).toBeVisible({ timeout: 20_000 })
    })

    // 4. Advance past the 7-day notice deadline (test DB only) and let the real recovery-cases job mark it READY_FOR_EXECUTION
    const yesterday = lagosOffsetDateString(-1)
    await dbUpdateRecoveryNoticeDeadline(recoveryCase.id, yesterday)
    const readyRes = await request.post('/api/cron/run', {
      headers: { Authorization: `Bearer ${E2E_CRON_SECRET}` },
      data: { job: 'recovery-cases', force: true },
    })
    expect(readyRes.status()).toBe(200)

    // 5. Admin 2 (dual control!) approves and executes recovery with MFA step-up
    await withRoleSession(browser, E2E_STAFF.admin2, async (adminPage) => {
      await adminPage.goto(`/admin/recovery/${recoveryCase.id}`)
      await expect(adminPage.getByRole('button', { name: 'Approve and execute' })).toBeVisible({
        timeout: 15_000,
      })

      const checkboxes = adminPage.getByRole('checkbox')
      const cbCount = await checkboxes.count()
      for (let i = 0; i < cbCount; i++) {
        await checkboxes.nth(i).check()
      }

      await adminPage.getByRole('button', { name: 'Approve and execute' }).click()
      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin2.email,
        totpSecret: E2E_STAFF.admin2.totpSecret,
      })

      await expect(
        adminPage.getByText(/Closed|Partly recovered|Recovered/i).first(),
      ).toBeVisible({ timeout: 25_000 })
    })
  })

  test('opens member settlement case -> freezes account -> computes -> owner approves -> verified payee -> dual-control payout -> closes case', async ({
    page,
    browser,
  }) => {
    const today = lagosTodayString()
    const transferRef = `E2E-SET-PAY-${Date.now()}`
    let caseId = ''

    // 1. Admin 1 opens settlement case for Chinedu Okafor (freezes account) and computes figures
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/settlements')
      await expect(adminPage.getByRole('heading', { name: 'Member settlements' })).toBeVisible()

      await adminPage
        .getByPlaceholder('Name, email or membership number')
        .first()
        .fill(E2E_MEMBERS.settlement.email)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.getByRole('button', { name: 'Choose' }).first().click()

      await adminPage.locator('select').first().selectOption('EXIT')
      await adminPage.locator('input[type="date"]').first().fill(today)
      await adminPage
        .locator('textarea')
        .first()
        .fill('Member submitted signed exit request for full settlement.')
      await adminPage.getByRole('checkbox').first().check()
      await adminPage.getByRole('button', { name: 'Open case and freeze account' }).click()

      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin1.email,
        totpSecret: E2E_STAFF.admin1.totpSecret,
      })

      await adminPage.waitForURL(/\/admin\/settlements\/[0-9a-f-]+/, { timeout: 25_000 })
      caseId = adminPage.url().split('/').pop()!

      await adminPage.getByRole('button', { name: 'Compute figures' }).click()
      await expect(adminPage.getByText(/Waiting for the owner to approve/i)).toBeVisible({
        timeout: 20_000,
      })
    })

    // 2. Verify frozen member can no longer sign in
    await page.goto('/login')
    await page.locator('#login-email').fill(E2E_MEMBERS.settlement.email)
    await page.locator('#login-password').fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Login', exact: true }).click()
    await expect(page.getByText('Invalid email or password.')).toBeVisible({ timeout: 15_000 })

    // 3. OWNER approves the computed settlement figures (OWNER-only + MFA step-up)
    await withRoleSession(browser, E2E_STAFF.owner, async (ownerPage) => {
      await ownerPage.goto(`/admin/settlements/${caseId}`)
      const approveSection = ownerPage.locator('div, section').filter({
        has: ownerPage.getByRole('button', { name: 'Approve figures' }),
      })
      await approveSection.getByRole('checkbox').first().check()
      await ownerPage.getByRole('button', { name: 'Approve figures' }).click()

      await completeStepUp(ownerPage, {
        email: E2E_STAFF.owner.email,
        totpSecret: E2E_STAFF.owner.totpSecret,
      })
      await expect(ownerPage.getByText(/APPROVED|Approved/i).first()).toBeVisible({
        timeout: 25_000,
      })
    })

    // 4. Admin 1 (dual control against approving OWNER) adds verified payee, starts payouts, records transfer, and closes case
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/settlements/${caseId}`)

      // Add payee matching deterministic Paystack mock: 5... -> "Olumide Bakare"
      await adminPage.getByPlaceholder('Full legal name').fill(E2E_MEMBERS.settlement.payeeName)
      await adminPage.getByPlaceholder('Share %, e.g. 50').fill('100')

      const bankSelect = adminPage.locator('select', {
        has: adminPage.locator('option', { hasText: 'Bank…' }),
      })
      await bankSelect.selectOption({ index: 1 })
      await adminPage
        .getByPlaceholder('10-digit account number')
        .fill(E2E_MEMBERS.settlement.payeeAccountNumber)
      await adminPage.getByRole('button', { name: 'Add payee' }).click()
      await expect(adminPage.getByText(E2E_MEMBERS.settlement.payeeName).first()).toBeVisible({
        timeout: 20_000,
      })

      // Start payouts
      await adminPage.getByRole('button', { name: /Start payouts of ₦/i }).click()
      await expect(adminPage.getByRole('button', { name: 'Record transfer' }).first()).toBeVisible({
        timeout: 20_000,
      })

      // Record payee bank transfer (dual control + MFA step-up)
      await adminPage.getByRole('button', { name: 'Record transfer' }).first().click()
      const transferForm = adminPage
        .locator('div.grid')
        .filter({ has: adminPage.getByRole('button', { name: 'Save transfer' }) })
        .first()
      await transferForm.locator('input[type="date"]').fill(today)
      await transferForm.locator('input:not([type="date"]):not([type="file"])').first().fill(transferRef)
      await transferForm.locator('input[type="file"]').setInputFiles({
        name: 'settlement-transfer.png',
        mimeType: 'image/png',
        buffer: createTinyPngBuffer('settlement-payout'),
      })
      await transferForm.getByRole('button', { name: 'Save transfer' }).click()

      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin1.email,
        totpSecret: E2E_STAFF.admin1.totpSecret,
      })
      await expect(adminPage.getByText(/Paid/i).first()).toBeVisible({ timeout: 25_000 })

      // Close case
      await adminPage.getByPlaceholder('Closing note (optional)').fill('Settlement completed and verified.')
      await adminPage.getByRole('button', { name: 'Close case' }).click()
      await expect(adminPage.getByText(/Closed/i).first()).toBeVisible({ timeout: 20_000 })
    })
  })
})
