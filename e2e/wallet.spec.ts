import { test, expect } from './support/test'
import { dbFindActiveSavingsByUser } from './support/db'
import { E2E_MEMBERS, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import {
  completeStepUp,
  getUserByEmail,
  lagosTodayString,
  loginAs,
  withRoleSession,
} from './support/helpers'

test.describe('Wallet partial allocation and dual-control wallet withdrawal', () => {
  test('applies partial wallet balance to savings with confirmation dialog, then completes dual-control wallet withdrawal', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.wallet.email)
    const savings = await dbFindActiveSavingsByUser(member.id)
    const transferRef = `E2E-WTH-PAY-${Date.now()}`

    // 1. Member applies partial wallet funds (₦10,000 of ₦80,000) to their savings plan
    await loginAs(page, { email: E2E_MEMBERS.wallet.email })
    await page.goto(`/dashboard/${member.id}/savings/${savings.id}`)

    await page.getByRole('button', { name: /Pay from wallet/i }).click()
    const walletSavDialog = page.getByRole('dialog', { name: 'Pay savings from wallet' })
    await expect(walletSavDialog).toBeVisible()
    await walletSavDialog.locator('#wallet-sav-amount').fill('10000')
    await walletSavDialog.getByRole('button', { name: 'Apply wallet' }).click()

    // Shared confirmation dialog (WalletApplyConfirmDialog)
    const confirmDialog = page.getByRole('dialog', { name: 'Pay from your wallet?' })
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog.getByText(/₦10,000\.00 will be deducted/i)).toBeVisible()
    await confirmDialog.getByRole('button', { name: 'Proceed' }).click()
    await expect(confirmDialog).toBeHidden({ timeout: 25_000 })

    // The wallet page renders its history twice (phone list + desktop table, UF-11): match only the visible copy.
    // 2. Member visits /wallet, verifies remaining ₦70,000 available, and requests ₦20,000 withdrawal
    await page.goto(`/dashboard/${member.id}/wallet`)
    await expect(page.getByRole('heading', { name: 'Wallet', exact: true })).toBeVisible()
    await expect(page.getByText('₦70,000.00').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })

    await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
    const wdDialog = page.getByRole('dialog', { name: 'Withdraw from your wallet' })
    await expect(wdDialog).toBeVisible()
    await wdDialog.locator('#wd-amount').fill('20000')
    await wdDialog.getByRole('button', { name: 'Request withdrawal' }).click()

    // Non-MFA member completes password step-up
    await completeStepUp(page, { email: E2E_MEMBERS.wallet.email })
    await expect(wdDialog).toBeHidden({ timeout: 25_000 })

    await page.goto(`/dashboard/${member.id}/wallet`)
    await expect(page.getByText('Awaiting approval').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('₦50,000.00').filter({ visible: true }).first()).toBeVisible()
    await expect(page.getByText('₦20,000.00').filter({ visible: true }).first()).toBeVisible()

    // 3. Admin 1 approves the withdrawal request (with MFA step-up)
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/wallet-withdrawals')
      const row = adminPage.locator('tr', { hasText: E2E_MEMBERS.wallet.name }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Approve' }).click()

      const approveDialog = adminPage.getByRole('dialog', { name: 'Approve withdrawal' })
      await expect(approveDialog).toBeVisible()
      await approveDialog.getByRole('button', { name: 'Confirm', exact: true }).click()

      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin1.email,
        totpSecret: E2E_STAFF.admin1.totpSecret,
      })
      await expect(approveDialog).toBeHidden({ timeout: 25_000 })
    })

    // 4. Admin 2 (dual control!) records the bank transfer with evidence + MFA step-up
    await withRoleSession(browser, E2E_STAFF.admin2, async (adminPage) => {
      await adminPage.goto('/admin/wallet-withdrawals?filter=approved')
      const row = adminPage.locator('tr', { hasText: E2E_MEMBERS.wallet.name }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Record payment' }).click()

      const payDialog = adminPage.getByRole('dialog', { name: 'Record the transfer' })
      await expect(payDialog).toBeVisible()
      await payDialog.locator('#ww-date').fill(lagosTodayString())
      await payDialog.locator('#ww-ref').fill(transferRef)
      await payDialog.locator('#ww-ev').setInputFiles({
        name: 'withdrawal-transfer.png',
        mimeType: 'image/png',
        buffer: createTinyPngBuffer('wallet-withdrawal-transfer'),
      })
      await payDialog.getByRole('button', { name: 'Confirm', exact: true }).click()

      await completeStepUp(adminPage, {
        email: E2E_STAFF.admin2.email,
        totpSecret: E2E_STAFF.admin2.totpSecret,
      })
      await expect(payDialog).toBeHidden({ timeout: 25_000 })
    })

    // 5. Member sees withdrawal Paid, balance ₦50,000, held ₦0
    await page.goto(`/dashboard/${member.id}/wallet`)
    await expect(page.getByText('Paid', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('₦50,000.00').filter({ visible: true }).first()).toBeVisible()
  })
})
