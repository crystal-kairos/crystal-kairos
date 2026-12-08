import { test, expect } from '@playwright/test'
import { E2E_MEMBERS, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import {
  getUserByEmail,
  lagosOffsetDateString,
  lagosTodayString,
  loginAs,
  withRoleSession,
} from './support/helpers'

test.describe('Loan application, guarantor consent/decline, revised offer re-consent, repayment, and early settlement', () => {
  test('guarantor declines request, evidence PDF is downloadable by guarantor and denied to unrelated member', async ({
    page,
    browser,
  }) => {
    const borrower = await getUserByEmail(E2E_MEMBERS.borrower.email)
    const guarantor = await getUserByEmail(E2E_MEMBERS.guarantor.email)

    // 1. Borrower submits loan application naming guarantor
    await loginAs(page, { email: E2E_MEMBERS.borrower.email })
    await page.goto(`/dashboard/${borrower.id}/loans/new`)
    await expect(page.getByRole('heading', { name: /Apply for a loan/i })).toBeVisible()

    await page.locator('#guarantorEmail').first().fill(E2E_MEMBERS.guarantor.email)
    await page.getByRole('button', { name: 'Verify' }).first().click()
    await expect(page.getByText(/will be asked to consent/i).first()).toBeVisible({ timeout: 15_000 })

    await page.locator('#amount').first().fill('50000')
    await page.getByRole('button', { name: /3 months/i }).first().click()
    await page.locator('#purpose').first().fill('Short-term inventory purchase (decline test)')
    await page.getByRole('checkbox').first().click()
    await page.getByRole('button', { name: 'Submit application' }).click()

    await page.waitForURL(new RegExp(`/dashboard/${borrower.id}/loans/[0-9a-f-]+`), {
      timeout: 25_000,
    })

    // 2. Guarantor declines the request and downloads consent evidence PDF
    let evidenceHref = ''
    await withRoleSession(browser, E2E_MEMBERS.guarantor, async (gPage) => {
      await gPage.goto(`/dashboard/${guarantor.id}/guarantees`)
      await expect(gPage.getByRole('heading', { name: 'Guarantees' })).toBeVisible()

      await gPage.getByRole('button', { name: 'Decline', exact: true }).first().click()
      await gPage.locator('textarea[id^="reason-"]').first().fill('Cannot commit capacity this month')
      await gPage.getByRole('button', { name: 'Decline request' }).first().click()

      await expect(gPage.getByText('You declined').first()).toBeVisible({ timeout: 20_000 })

      const pdfLink = gPage.locator('a[href*="/api/guarantees/"][href*="/evidence"]').first()
      await expect(pdfLink).toBeVisible({ timeout: 15_000 })
      evidenceHref = (await pdfLink.getAttribute('href')) || ''
      expect(evidenceHref).toContain('/api/guarantees/')

      // Guarantor can download the evidence PDF
      const res = await gPage.request.get(evidenceHref)
      expect(res.status()).toBe(200)
      expect(res.headers()['content-type']).toContain('application/pdf')
      const body = await res.body()
      expect(body.subarray(0, 4).toString('ascii')).toBe('%PDF')
    })

    // 3. Unrelated member is denied access to the guarantor's consent evidence PDF (403)
    await withRoleSession(browser, E2E_MEMBERS.savings, async (otherPage) => {
      const res = await otherPage.request.get(evidenceHref)
      expect(res.status()).toBe(403)
    })
  })

  test('applies -> guarantor consents -> admin approves smaller amount -> both re-consent -> dual-control disbursement -> past value date receipt + under review -> early settlement from wallet', async ({
    page,
    browser,
  }) => {
    const borrower = await getUserByEmail(E2E_MEMBERS.borrower.email)
    const guarantor = await getUserByEmail(E2E_MEMBERS.guarantor.email)
    const today = lagosTodayString()
    const yesterday = lagosOffsetDateString(-1)
    const dsbRef = `E2E-DSB-${Date.now()}`
    const inst1Ref = `E2E-INST1-${Date.now()}`
    const inst2Ref = `E2E-INST2-${Date.now()}`

    // 1. Borrower applies for ₦100,000 for 3 months
    await loginAs(page, { email: E2E_MEMBERS.borrower.email })
    await page.goto(`/dashboard/${borrower.id}/loans/new`)
    await page.locator('#guarantorEmail').first().fill(E2E_MEMBERS.guarantor.email)
    await page.getByRole('button', { name: 'Verify' }).first().click()
    await expect(page.getByText(/will be asked to consent/i).first()).toBeVisible({ timeout: 15_000 })

    await page.locator('#amount').first().fill('100000')
    await page.getByRole('button', { name: /3 months/i }).first().click()
    await page.locator('#purpose').first().fill('Equipment upgrade for cooperative business')
    await page.getByRole('checkbox').first().click()
    await page.getByRole('button', { name: 'Submit application' }).click()

    await page.waitForURL(new RegExp(`/dashboard/${borrower.id}/loans/[0-9a-f-]+`), {
      timeout: 25_000,
    })
    const loanId = page.url().split('/').pop()!

    // 2. Guarantor consents to initial application
    await withRoleSession(browser, E2E_MEMBERS.guarantor, async (gPage) => {
      await gPage.goto(`/dashboard/${guarantor.id}/guarantees`)
      await gPage.getByRole('checkbox').first().click()
      await gPage.getByRole('button', { name: 'Accept', exact: true }).first().click()
      await expect(gPage.getByText('You accepted').first()).toBeVisible({ timeout: 20_000 })
    })

    // 3. Admin 1 approves a SMALLER amount (₦80,000 instead of ₦100,000) -> triggers re-consent (D-10)
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto(`/admin/loans/${loanId}`)
      await adminPage.getByRole('button', { name: 'Review & approve' }).click()

      const approveDialog = adminPage.getByRole('dialog', { name: 'Approve loan' })
      await expect(approveDialog).toBeVisible()
      await approveDialog.locator('#approveAmount').fill('80000')
      await expect(
        approveDialog.getByText(/These terms differ from the application: re-consent will be required/i),
      ).toBeVisible()
      await approveDialog.getByRole('button', { name: /Approve ₦/i }).click()
      await expect(approveDialog).toBeHidden({ timeout: 25_000 })
      await expect(adminPage.getByText('Revised offer').first()).toBeVisible({ timeout: 15_000 })
    })

    // 4. Guarantor re-consents to the revised terms
    await withRoleSession(browser, E2E_MEMBERS.guarantor, async (gPage) => {
      await gPage.goto(`/dashboard/${guarantor.id}/guarantees`)
      await expect(gPage.getByText(/New terms/i).first()).toBeVisible({ timeout: 15_000 })
      await gPage.getByRole('checkbox').first().click()
      await gPage.getByRole('button', { name: 'Accept', exact: true }).first().click()
      await expect(gPage.getByText('You accepted').first()).toBeVisible({ timeout: 20_000 })
    })

    // 5. Borrower accepts the revised loan offer
    await page.goto(`/dashboard/${borrower.id}/loans/${loanId}`)
    await expect(page.getByText('Revised loan offer').first()).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Accept offer' }).click()
    await expect(page.getByText('Awaiting disbursement').first()).toBeVisible({ timeout: 20_000 })

    // 6. Admin 2 (dual control: different staff from approver Admin 1) records disbursement
    await withRoleSession(browser, E2E_STAFF.admin2, async (adminPage) => {
      await adminPage.goto(`/admin/loans/${loanId}`)
      await adminPage.getByRole('button', { name: 'Record disbursement' }).click()

      const dsbDialog = adminPage.getByRole('dialog', { name: 'Record disbursement' })
      await expect(dsbDialog).toBeVisible()
      await dsbDialog.locator('#valueDate').fill(today)
      await dsbDialog.locator('#bankReference').fill(dsbRef)
      await dsbDialog.locator('input[type="file"]').setInputFiles({
        name: 'disbursement-slip.png',
        mimeType: 'image/png',
        buffer: createTinyPngBuffer('loan-disbursement'),
      })
      await dsbDialog.getByRole('button', { name: 'Confirm disbursement' }).click()
      await expect(dsbDialog).toBeHidden({ timeout: 25_000 })
      await expect(adminPage.getByText('Active', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      })
    })

    // 7. Borrower submits receipt for Instalment 1
    await page.goto(`/dashboard/${borrower.id}/loans/${loanId}`)
    await expect(page.getByRole('button', { name: 'Pay instalment' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('button', { name: 'Pay instalment' }).click()

    let payDialog = page.getByRole('dialog', { name: 'Pay an instalment' })
    await expect(payDialog).toBeVisible()
    await payDialog.locator('#paidOn').fill(today)
    await payDialog.locator('#bankRef').fill(inst1Ref)
    await payDialog.locator('input[type="file"]').setInputFiles({
      name: 'instalment-1.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('loan-inst-1'),
    })
    await payDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(payDialog).toBeHidden({ timeout: 25_000 })

    // 8. Admin 1 confirms Instalment 1 with a PAST value date (yesterday) + reason
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/verification')
      await adminPage.getByLabel('Search receipts').first().fill(inst1Ref)
      await adminPage.getByRole('button', { name: 'Search' }).first().click()
      await adminPage.waitForURL((u) => u.searchParams.get('q') === inst1Ref, { timeout: 15_000 })
      await expect(adminPage.getByText(inst1Ref).first()).toBeVisible({ timeout: 15_000 })

      await adminPage.getByRole('button', { name: 'Review' }).first().click()
      const reviewDialog = adminPage.getByRole('dialog')
      await expect(reviewDialog).toBeVisible()
      await reviewDialog.locator('#rv-date').fill(yesterday)
      await reviewDialog
        .locator('#rv-date-reason')
        .fill('Bank statement confirms transfer settled yesterday.')
      await reviewDialog.getByRole('button', { name: /Confirm ₦/i }).click()
      await expect(reviewDialog).toBeHidden({ timeout: 25_000 })
    })

    // 9. Borrower sees Instalment 1 Paid and uploads receipt for Instalment 2 ("Payment under review")
    await page.goto(`/dashboard/${borrower.id}/loans/${loanId}`)
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Pay instalment' }).click()

    payDialog = page.getByRole('dialog', { name: 'Pay an instalment' })
    await expect(payDialog).toBeVisible()
    await payDialog.locator('#paidOn').fill(today)
    await payDialog.locator('#bankRef').fill(inst2Ref)
    await payDialog.locator('input[type="file"]').setInputFiles({
      name: 'instalment-2.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('loan-inst-2'),
    })
    await payDialog.getByRole('button', { name: 'Submit receipt' }).click()
    await expect(payDialog).toBeHidden({ timeout: 25_000 })

    await page.goto(`/dashboard/${borrower.id}/loans/${loanId}`)
    await expect(page.getByText('Payment under review').first()).toBeVisible({ timeout: 15_000 })

    // 10. Early settlement of the remaining loan from the member's wallet (with WalletApplyConfirmDialog)
    await page.getByRole('button', { name: 'Settle early' }).click()
    const settleDialog = page.getByRole('dialog', { name: 'Settle the loan' })
    await expect(settleDialog).toBeVisible()
    await settleDialog.getByRole('button', { name: /Pay ₦.* from wallet/i }).click()

    const confirmWalletDialog = page.getByRole('dialog', { name: 'Pay from your wallet?' })
    await expect(confirmWalletDialog).toBeVisible()
    await confirmWalletDialog.getByRole('button', { name: 'Proceed' }).click()

    await expect(confirmWalletDialog).toBeHidden({ timeout: 25_000 })
    await page.goto(`/dashboard/${borrower.id}/loans/${loanId}`)
    await expect(page.getByText('Repaid', { exact: true }).first()).toBeVisible({ timeout: 20_000 })
  })
})
