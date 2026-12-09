import { test, expect } from './support/test'
import { dbFindActiveSavingsByUser } from './support/db'
import { E2E_MEMBERS, E2E_STAFF } from './support/constants'
import { createTinyPdfBuffer, createTinyPngBuffer } from './support/files'
import {
  completeStepUp,
  getUserByEmail,
  lagosTodayString,
  loginAs,
  withRoleSession,
} from './support/helpers'

test.describe('Receipt rejection/re-upload, payment reversal, and unidentified deposit assignment', () => {
  test('uploads receipt -> admin rejects -> member re-uploads -> admin confirms -> admin reverses with step-up', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.receipt.email)
    const savings = await dbFindActiveSavingsByUser(member.id)

    const rejectedRef = `E2E-REJ-${Date.now()}`
    const reuploadRef = `E2E-REUP-${Date.now()}`
    const rejectionReason = 'Receipt is illegible; please upload a clear bank receipt.'

    // 1. Member uploads initial receipt on their active savings plan
    await loginAs(page, { email: E2E_MEMBERS.receipt.email })
    await page.goto(`/dashboard/${member.id}/savings/${savings.id}`)

    await page.getByRole('button', { name: 'Upload deposit receipt' }).click()
    let depDialog = page.getByRole('dialog', { name: 'Upload a deposit receipt' })
    await expect(depDialog).toBeVisible()
    await depDialog.locator('#dep-amount').fill('10000')
    await depDialog.locator('#dep-date').fill(lagosTodayString())
    await depDialog.locator('#dep-ref').fill(rejectedRef)
    await depDialog.locator('input[type="file"]').setInputFiles({
      name: 'blurry-receipt.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('receipt-reject'),
    })
    await depDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(depDialog).toBeHidden({ timeout: 25_000 })

    // 2. Admin 1 rejects the receipt with a reason on /admin/verification
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/verification')
      await adminPage.getByLabel('Search receipts').first().fill(rejectedRef)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.waitForURL((u) => u.searchParams.get('q') === rejectedRef, { timeout: 15_000 })
      await expect(adminPage.getByText(rejectedRef).first()).toBeVisible({ timeout: 15_000 })

      await adminPage.getByRole('button', { name: 'Review' }).first().click()
      const reviewDialog = adminPage.getByRole('dialog')
      await expect(reviewDialog).toBeVisible()
      await reviewDialog.getByRole('button', { name: 'Reject', exact: true }).click()
      await reviewDialog.locator('#rv-reject').fill(rejectionReason)
      await reviewDialog.getByRole('button', { name: 'Reject receipt' }).click()
      await expect(reviewDialog).toBeHidden({ timeout: 25_000 })
    })

    // 3. Member sees the rejection reason and re-uploads a replacement receipt
    await page.goto(`/dashboard/${member.id}/savings/${savings.id}`)
    await expect(page.getByText('Rejected', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(rejectionReason)).toBeVisible()

    await page.getByRole('button', { name: 'Re-upload' }).first().click()
    depDialog = page.getByRole('dialog', { name: 'Upload a deposit receipt' })
    await expect(depDialog).toBeVisible()
    await depDialog.locator('#dep-amount').fill('10000')
    await depDialog.locator('#dep-date').fill(lagosTodayString())
    await depDialog.locator('#dep-ref').fill(reuploadRef)
    await depDialog.locator('input[type="file"]').setInputFiles({
      name: 'clear-receipt.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('receipt-reupload'),
    })
    await depDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(depDialog).toBeHidden({ timeout: 25_000 })

    // 4. Admin 1 confirms the replacement receipt, then reverses the payment with MFA step-up
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/verification')
      await adminPage.getByLabel('Search receipts').first().fill(reuploadRef)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.waitForURL((u) => u.searchParams.get('q') === reuploadRef, { timeout: 15_000 })
      await expect(adminPage.getByText(reuploadRef).first()).toBeVisible({ timeout: 15_000 })

      await adminPage.getByRole('button', { name: 'Review' }).first().click()
      const reviewDialog = adminPage.getByRole('dialog')
      await expect(reviewDialog).toBeVisible()
      await reviewDialog.getByRole('button', { name: /Confirm ₦/i }).click()
      await expect(reviewDialog).toBeHidden({ timeout: 25_000 })

      // Navigate to Recently confirmed -> Reverse…
      await adminPage.getByRole('button', { name: 'Recently confirmed' }).click()
      await adminPage.waitForURL('**/admin/verification**tab=confirmed**')
      await adminPage.getByLabel('Search receipts').first().fill(reuploadRef)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.waitForURL((u) => u.searchParams.get('q') === reuploadRef, { timeout: 15_000 })

      const reverseLink = adminPage.getByRole('link', { name: 'Reverse…' }).first()
      await expect(reverseLink).toBeVisible({ timeout: 15_000 })
      await reverseLink.click()

      await adminPage.waitForURL('**/admin/reversals**')
      await adminPage.getByRole('button', { name: 'Reverse…' }).first().click()

      const reverseDialog = adminPage.getByRole('dialog', { name: /Reverse payment/i })
      await expect(reverseDialog).toBeVisible()
      await reverseDialog
        .locator('#rp-reason')
        .fill('Bank reversed the inbound transfer after settlement.')
      await reverseDialog.getByRole('button', { name: 'Reverse payment' }).click()

      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin1.email,
        totpSecret: E2E_STAFF.admin1.totpSecret,
      })
      await expect(reverseDialog).toBeHidden({ timeout: 25_000 })
      await expect(adminPage.getByText('Reversed', { exact: true }).filter({ visible: true }).first()).toBeVisible({
        timeout: 15_000,
      })
    })
  })

  test('records an unidentified deposit and assigns it to a member wallet', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.receipt.email)
    const udpRef = `E2E-UDP-${Date.now()}`

    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/reconciliation/unidentified')
      await expect(adminPage.getByRole('heading', { name: 'Unidentified deposits' })).toBeVisible()

      await adminPage.getByRole('button', { name: 'Record deposit' }).click()
      const recordDialog = adminPage.getByRole('dialog', {
        name: 'Record an unidentified deposit',
      })
      await expect(recordDialog).toBeVisible()

      await recordDialog.locator('#ud-amount').fill('15000')
      await recordDialog.locator('#ud-date').fill(lagosTodayString())
      await recordDialog.locator('#ud-ref').fill(udpRef)
      await recordDialog.locator('#ud-sender').fill('Unknown Transfer Sender')
      await recordDialog.locator('#ud-narr').fill('Transfer without member ID')
      await recordDialog.locator('#ud-ev').setInputFiles({
        name: 'statement-extract.pdf',
        mimeType: 'application/pdf',
        buffer: createTinyPdfBuffer('udp-statement'),
      })
      await recordDialog.locator('#ud-reason').fill('Recorded from daily cooperative bank statement')
      await recordDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(recordDialog).toBeHidden({ timeout: 25_000 })

      // Assign the recorded deposit to e2e-receipt@example.test's wallet
      const row = adminPage.locator('tr', { hasText: udpRef }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Assign' }).click()

      const assignDialog = adminPage.getByRole('dialog', { name: 'Assign to a member' })
      await expect(assignDialog).toBeVisible()
      await assignDialog.locator('#ud-member').fill(E2E_MEMBERS.receipt.email)
      await assignDialog
        .getByRole('button', { name: new RegExp(E2E_MEMBERS.receipt.name, 'i') })
        .first()
        .click()
      await expect(assignDialog.locator('#ud-target')).toBeVisible()
      await assignDialog.locator('#ud-reason').fill('Confirmed sender matches member account')
      await assignDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(assignDialog).toBeHidden({ timeout: 25_000 })
    })

    // Member verifies the assigned ₦15,000 is now in their wallet
    await loginAs(page, { email: E2E_MEMBERS.receipt.email })
    await page.goto(`/dashboard/${member.id}/wallet`)
    await expect(page.getByText('₦15,000.00').first()).toBeVisible({ timeout: 15_000 })
  })
})
