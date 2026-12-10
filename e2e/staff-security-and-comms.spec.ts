import { test, expect } from './support/test'
import { E2E_MEMBERS, E2E_PASSWORD, E2E_STAFF } from './support/constants'
import { generateCurrentTotp, generateNextTotpForUser } from './support/mfa'
import { completeStepUp, getUserByEmail, loginAs, settleOnNavigation, withRoleSession } from './support/helpers'

test.describe('Staff MFA enrolment, login lockout, policy-update drafts, and custom broadcast scheduling', () => {
  test('staff without MFA is redirected to /security, enrols TOTP + saves backup codes, then signs in via MFA challenge', async ({
    page,
  }) => {
    // 1. Sign in as staff without MFA -> redirected to /security?reason=mfa_required
    await loginAs(page, { email: E2E_STAFF.adminNoMfa.email })
    await page.waitForURL('**/security**', { timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Account Security & MFA' })).toBeVisible()

    // 2. Start MFA configuration, read secret from DOM, activate with real TOTP
    await page.getByRole('button', { name: 'Configure MFA' }).click()
    const secretEl = page.locator('code').first()
    await expect(secretEl).toBeVisible({ timeout: 15_000 })
    const enrolledSecret = (await secretEl.innerText()).replace(/\s+/g, '')
    expect(enrolledSecret.length).toBeGreaterThanOrEqual(16)

    const code = generateCurrentTotp(enrolledSecret)
    await page.getByPlaceholder('123456').fill(code)
    await page.getByRole('button', { name: 'Activate MFA' }).click()

    await expect(page.getByText('Save Your Emergency Backup Codes')).toBeVisible({ timeout: 20_000 })
    // UF-04: the codes can be downloaded as a dated .txt file.
    await expect(page.getByRole('button', { name: 'Copy all' })).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download .txt' }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^crystal-kairos-backup-codes-\d{4}-\d{2}-\d{2}\.txt$/)
    await page.getByRole('button', { name: 'I have saved these codes' }).click()
    await page.waitForURL('**/admin**', { timeout: 20_000 })

    // 3. Open fresh session and verify MFA challenge is now enforced on sign-in
    const freshCtx = await page.context().browser()!.newContext()
    const freshPage = settleOnNavigation(await freshCtx.newPage())
    try {
      await freshPage.goto('/login')
      await freshPage.locator('#login-email').fill(E2E_STAFF.adminNoMfa.email)
      await freshPage.locator('#login-password').fill(E2E_PASSWORD)
      await freshPage.getByRole('button', { name: 'Login', exact: true }).click()

      await freshPage.waitForURL('**/login/mfa**', { timeout: 20_000 })
      await expect(freshPage.getByRole('heading', { name: 'Two-Factor Authentication' })).toBeVisible()

      const nextCode = await generateNextTotpForUser(E2E_STAFF.adminNoMfa.email, enrolledSecret)
      await freshPage.locator('#mfa-code').fill(nextCode)
      // UF-04: trust this browser so the next sign-in skips the code.
      await freshPage.getByLabel(/Don.t ask for a code on this device for 7 days/).check()
      await freshPage.getByRole('button', { name: 'Verify Code' }).click()
      await freshPage.waitForURL('**/admin**', { timeout: 20_000 })

      // 4. Sign out and back in on the same browser: password only, no MFA challenge.
      await freshPage.context().clearCookies({ name: /authjs/ })
      await freshPage.goto('/login')
      await freshPage.locator('#login-email').fill(E2E_STAFF.adminNoMfa.email)
      await freshPage.locator('#login-password').fill(E2E_PASSWORD)
      await freshPage.getByRole('button', { name: 'Login', exact: true }).click()
      await freshPage.waitForURL('**/admin**', { timeout: 20_000 })
      expect(new URL(freshPage.url()).pathname.startsWith('/login')).toBe(false)

      // 5. The security page lists the device; revoking it brings the challenge back.
      await freshPage.goto('/security')
      await expect(freshPage.getByRole('heading', { name: 'Trusted devices' })).toBeVisible({ timeout: 20_000 })
      await expect(freshPage.getByText('This device')).toBeVisible()
      freshPage.once('dialog', (d) => void d.accept())
      await freshPage.getByRole('button', { name: 'Revoke all', exact: true }).click()
      await expect(freshPage.getByText('No trusted devices. Every sign-in asks for a code.')).toBeVisible({
        timeout: 20_000,
      })
    } finally {
      await freshCtx.close()
    }
  })

  test('locks out staff account after 5 consecutive failed logins even when correct password is supplied on 6th attempt; the owner unlocks it', async ({
    page,
    browser,
  }) => {
    await page.goto('/login')

    // 5 failed password attempts trigger LOCKOUT_CONFIG.maxFailures = 5
    for (let attempt = 1; attempt <= 5; attempt++) {
      await page.locator('#login-email').fill(E2E_STAFF.adminLockout.email)
      await page.locator('#login-password').fill(`WrongPassword!${attempt}`)
      await page.getByRole('button', { name: 'Login', exact: true }).click()
      await expect(page.getByText('Invalid email or password.').first()).toBeVisible({
        timeout: 15_000,
      })
    }

    // 6th attempt with the CORRECT password is still rejected because the account is locked
    await page.locator('#login-email').fill(E2E_STAFF.adminLockout.email)
    await page.locator('#login-password').fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Login', exact: true }).click()
    await expect(page.getByText('Invalid email or password.').first()).toBeVisible({
      timeout: 15_000,
    })
    await expect(page).toHaveURL(/\/login/)

    // OQ-42 / F-01: the owner unlocks the account from the staff Security page (reason + step-up).
    const locked = await getUserByEmail(E2E_STAFF.adminLockout.email)
    await withRoleSession(browser, E2E_STAFF.owner, async (ownerPage) => {
      await ownerPage.goto('/admin/settings')
      await expect(ownerPage.locator(`a[href="/admin/settings/staff/${locked.id}"]`).first()).toBeAttached()
      await ownerPage.goto(`/admin/settings/staff/${locked.id}`)
      const panel = ownerPage.getByRole('region', { name: 'Account security' })
      await expect(panel).toContainText('Locked until')
      await panel.getByRole('button', { name: 'Unlock account' }).click()
      const dialog = ownerPage.getByRole('dialog', { name: 'Unlock the account' })
      await dialog.getByLabel('Reason').fill('Staff member confirmed the failed attempts in person')
      await dialog.getByRole('button', { name: 'Unlock account' }).click()
      await completeStepUp(ownerPage, { email: E2E_STAFF.owner.email, totpSecret: E2E_STAFF.owner.totpSecret })
      await expect(ownerPage.getByText('The account was unlocked.')).toBeVisible({ timeout: 20_000 })
      await expect(panel).toContainText('Not locked')
    })

    // The correct password now gets past the lock to the MFA challenge.
    await page.locator('#login-email').fill(E2E_STAFF.adminLockout.email)
    await page.locator('#login-password').fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Login', exact: true }).click()
    await page.waitForURL('**/login/mfa**', { timeout: 20_000 })
  })

  test('loan rate change creates policy-update draft, owner sends it, and active member receives in-app notice', async ({
    page,
    browser,
  }) => {
    const policyMember = await getUserByEmail(E2E_MEMBERS.policyMember.email)

    // 1. OWNER updates 12-Month loan rate -> triggers policy-update draft -> sends announcement
    await withRoleSession(browser, E2E_STAFF.owner, async (ownerPage) => {
      await ownerPage.goto('/admin/loans/settings')
      await expect(
        ownerPage.getByRole('heading', { name: /Loan Term Rates/i }),
      ).toBeVisible()

      await ownerPage.getByRole('button', { name: /^12 Months/ }).click()
      await ownerPage.locator('#monthlyInterest').fill('4.25')
      await ownerPage.getByRole('button', { name: /Save 12-Month Terms/i }).click()

      // Pending policy-update draft banner appears
      const reviewLink = ownerPage.getByRole('link', { name: 'Review draft' })
      await expect(reviewLink).toBeVisible({ timeout: 20_000 })
      await reviewLink.click()

      await ownerPage.waitForURL('**/admin/policy-updates/**')
      await ownerPage.getByRole('button', { name: 'Send to all active members' }).click()

      const confirmDialog = ownerPage.getByRole('dialog', { name: 'Confirm immediate send' })
      await expect(confirmDialog).toBeVisible()
      const phrasePlaceholder =
        (await confirmDialog.locator('#confirm-send-phrase').getAttribute('placeholder')) || ''
      expect(phrasePlaceholder).toMatch(/^SEND \d+$/)
      await confirmDialog.locator('#confirm-send-phrase').fill(phrasePlaceholder)
      await confirmDialog.getByRole('button', { name: /Send to \d+ member/i }).click()
      await expect(confirmDialog).toBeHidden({ timeout: 25_000 })
      await expect(ownerPage.getByText('Sent', { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      })
    })

    // 2. Active member sees the policy-update in-app notification
    await loginAs(page, { email: E2E_MEMBERS.policyMember.email })
    await page.goto(`/dashboard/${policyMember.id}/notifications`)
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    await expect(page.getByText(/Policy|Rate|Loan/i).first()).toBeVisible({ timeout: 15_000 })
  })

  test('schedules a custom member reminder broadcast and cancels it before dispatch', async ({
    browser,
  }) => {
    const campaignTitle = `E2E Scheduled Reminder ${Date.now()}`

    // Compute a future local datetime string (tomorrow at 10:00)
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    const scheduledForValue = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(
      tomorrow.getDate(),
    )}T10:00`

    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/notifications/broadcasts')
      await expect(
        adminPage.getByRole('heading', { name: 'Custom & bulk notifications' }),
      ).toBeVisible()

      // Switch to Schedule campaign mode
      await adminPage.getByRole('button', { name: 'Schedule campaign' }).first().click()

      // Pick Specific members -> add E2E Policy Member (scoped away from the sidebar "Add" button)
      await adminPage.getByRole('button', { name: 'Specific members' }).click()
      await adminPage.locator('#member-picker-search').fill(E2E_MEMBERS.policyMember.name)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      const pickerResult = adminPage
        .locator('div', { hasText: E2E_MEMBERS.policyMember.name })
        .filter({ has: adminPage.getByRole('button', { name: 'Add', exact: true }) })
        .last()
      await pickerResult.getByRole('button', { name: 'Add', exact: true }).click()

      await adminPage.locator('#campaign-title').fill(campaignTitle)
      await adminPage
        .locator('#campaign-message')
        .fill('Friendly reminder: monthly cooperative meeting holds next week.')
      await adminPage.locator('#campaign-scheduled-for').fill(scheduledForValue)

      await adminPage.getByRole('button', { name: 'Preview audience & message' }).click()
      const scheduleSubmit = adminPage
        .getByRole('button', { name: 'Schedule campaign' })
        .last()
      await expect(scheduleSubmit).toBeEnabled({ timeout: 15_000 })
      await scheduleSubmit.click()

      const confirmDialog = adminPage.getByRole('dialog', { name: 'Confirm scheduled campaign' })
      await expect(confirmDialog).toBeVisible()
      await confirmDialog.getByRole('button', { name: 'Schedule campaign' }).click()
      await expect(confirmDialog).toBeHidden({ timeout: 25_000 })

      // Verify campaign appears as Scheduled and cancel it
      const row = adminPage.locator('tr', { hasText: campaignTitle }).first()
      await expect(row).toBeVisible({ timeout: 20_000 })
      await row.getByRole('button', { name: 'Cancel' }).click()

      const cancelDialog = adminPage.getByRole('dialog', { name: 'Cancel scheduled campaign' })
      await expect(cancelDialog).toBeVisible()
      await cancelDialog.locator('#cancel-campaign-reason').fill('Meeting date moved')
      await cancelDialog.getByRole('button', { name: 'Cancel campaign' }).click()
      await expect(cancelDialog).toBeHidden({ timeout: 25_000 })

      await expect(
        adminPage.locator('tr', { hasText: campaignTitle }).getByText(/Cancelled/i),
      ).toBeVisible({ timeout: 15_000 })
    })
  })

  test('member page: the owner gets every account action, an admin never gets "Sign out everywhere"', async ({
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.savings.email)
    await withRoleSession(browser, E2E_STAFF.owner, async (ownerPage) => {
      await ownerPage.goto(`/admin/members/${member.id}`)
      const panel = ownerPage.getByRole('region', { name: 'Account security' })
      await expect(panel).toBeVisible({ timeout: 20_000 })
      await expect(panel.getByRole('button', { name: 'Deactivate account' })).toBeVisible()
    })
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/members/${member.id}`)
      const panel = adminPage.getByRole('region', { name: 'Account security' })
      await expect(panel).toBeVisible({ timeout: 20_000 })
      await expect(panel.getByRole('button', { name: 'Deactivate account' })).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Sign out everywhere' })).toHaveCount(0)
    })
  })
})
