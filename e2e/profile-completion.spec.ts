import { test, expect } from './support/test'
import { E2E_MEMBERS, E2E_STAFF } from './support/constants'
import { createTinyPngBuffer } from './support/files'
import { getUserByEmail, loginAs, withRoleSession } from './support/helpers'

test.describe('Member profile completion and profile-change approval', () => {
  test('completes passport photo, bank account, and next-of-kin change approval + rejection', async ({
    page,
    browser,
  }) => {
    const member = await getUserByEmail(E2E_MEMBERS.profile.email)

    await loginAs(page, { email: E2E_MEMBERS.profile.email })
    await expect(page).toHaveURL(new RegExp(`/dashboard/${member.id}`))
    await expect(page.getByRole('heading', { name: 'Profile Completion Status' }).first()).toBeVisible()

    // 1. Upload passport photo on /profile
    await page.goto(`/dashboard/${member.id}/profile`)
    const uploadPhotoBtn = page.getByRole('button', { name: /Upload photo|Replace photo/i })
    await expect(uploadPhotoBtn).toBeVisible()
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      uploadPhotoBtn.click(),
    ])
    await fileChooser.setFiles({
      name: 'passport-photo.png',
      mimeType: 'image/png',
      buffer: createTinyPngBuffer('profile-passport'),
    })
    await expect(page.getByText('Passport photo saved.')).toBeVisible({ timeout: 20_000 })

    // 2. Add verified bank account on /banks (Paystack deterministic mock: 0... -> "Ade Wale")
    await page.goto(`/dashboard/${member.id}/banks`)
    await page.getByRole('button', { name: 'Add Bank Account' }).click()
    const addBankDialog = page.getByRole('dialog', { name: 'Add Bank Account' })
    await expect(addBankDialog).toBeVisible()

    await addBankDialog.getByRole('combobox').click()
    await page.getByPlaceholder('Type bank name or code...').fill('Access Bank')
    await page.getByRole('button', { name: /Access Bank/i }).first().click()

    await addBankDialog.locator('#account-num-input').fill(E2E_MEMBERS.profile.mockAccountNumber)
    await expect(addBankDialog.locator('#account-name-input')).toHaveValue('Ade Wale', {
      timeout: 15_000,
    })
    await addBankDialog.getByRole('button', { name: 'Add Account' }).click()
    await expect(addBankDialog).toBeHidden({ timeout: 20_000 })
    await expect(page.getByText('Primary').first()).toBeVisible()

    // 3. Submit Next of Kin update request on /profile
    await page.goto(`/dashboard/${member.id}/profile`)
    await page.getByRole('button', { name: 'Edit Next of Kin' }).click()
    const nokDialog = page.getByRole('dialog', { name: 'Update Next of Kin' })
    await expect(nokDialog).toBeVisible()

    await nokDialog.locator('#nok-name').fill('Bola Ade')
    await nokDialog.locator('#nok-phone').fill('+2348091112233')
    await nokDialog.locator('#nok-occupation').fill('Pharmacist')
    await nokDialog.locator('#nok-address').fill('8 Allen Avenue, Ikeja, Lagos')
    // UF-13: bank from the list; the account name is looked up with the bank (mock: 2... -> "Chinedu Okafor").
    await nokDialog.locator('#nok-bank').click()
    await page.getByPlaceholder('Type bank name or code...').fill('Access Bank')
    await page.getByRole('button', { name: /Access Bank/i }).first().click()
    await nokDialog.locator('#nok-account-num').fill('2222333444')
    await expect(nokDialog.locator('#nok-account-name')).toHaveValue('Chinedu Okafor', { timeout: 15_000 })
    await nokDialog.getByRole('button', { name: 'Submit for Approval' }).click()

    await expect(nokDialog).toBeHidden({ timeout: 20_000 })
    await expect(page.getByText('Under review').first()).toBeVisible({ timeout: 15_000 })

    // 4. Admin 1 approves the Next of Kin change request
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/profile-changes')
      await expect(adminPage.getByRole('heading', { name: 'Profile Change Review Queue' })).toBeVisible()
      await adminPage.getByPlaceholder('Search member name or email...').first().fill(E2E_MEMBERS.profile.email)

      const row = adminPage.locator('tr', { hasText: 'Ade Wale' }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Approve' }).click()

      const approveDialog = adminPage.getByRole('dialog', { name: 'Approve Profile Change' })
      await expect(approveDialog).toBeVisible()
      await approveDialog.getByRole('button', { name: 'Confirm & Apply' }).click()
      await expect(approveDialog).toBeHidden({ timeout: 20_000 })
    })

    // 5. Verify profile is now complete (100%) and Next of Kin updated
    await page.goto(`/dashboard/${member.id}/profile`)
    await expect(page.getByText('Bola Ade').first()).toBeVisible()
    await page.goto(`/dashboard/${member.id}`)
    await expect(page.getByText('Profile Completion Status')).toHaveCount(0)

    // 6. Submit a second Next of Kin change and have Admin 1 reject it with a reason
    await page.goto(`/dashboard/${member.id}/profile`)
    await page.getByRole('button', { name: 'Edit Next of Kin' }).click()
    const nokDialog2 = page.getByRole('dialog', { name: 'Update Next of Kin' })
    await nokDialog2.locator('#nok-name').fill('Unverified Kin')
    await nokDialog2.locator('#nok-phone').fill('+2348094445566')
    await nokDialog2.locator('#nok-occupation').fill('Trader')
    await nokDialog2.locator('#nok-address').fill('99 Broad Street, Lagos')
    // UF-13: bank from the list; the account name is looked up with the bank (mock: 3... -> "Amina Ibrahim").
    await nokDialog2.locator('#nok-bank').click()
    await page.getByPlaceholder('Type bank name or code...').fill('Access Bank')
    await page.getByRole('button', { name: /Access Bank/i }).first().click()
    await nokDialog2.locator('#nok-account-num').fill('3333444555')
    await expect(nokDialog2.locator('#nok-account-name')).toHaveValue('Amina Ibrahim', { timeout: 15_000 })
    await nokDialog2.getByRole('button', { name: 'Submit for Approval' }).click()
    await expect(nokDialog2).toBeHidden({ timeout: 20_000 })

    const rejectionReason = 'Phone number could not be verified with member.'
    await withRoleSession(browser, E2E_STAFF.admin1, async (adminPage) => {
      await adminPage.goto('/admin/profile-changes')
      await adminPage.getByPlaceholder('Search member name or email...').first().fill(E2E_MEMBERS.profile.email)
      const row = adminPage.locator('tr', { hasText: 'Ade Wale' }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.getByRole('button', { name: 'Reject' }).click()

      const rejectDialog = adminPage.getByRole('dialog', { name: 'Reject Profile Change' })
      await expect(rejectDialog).toBeVisible()
      await rejectDialog.locator('#rejectReason').fill(rejectionReason)
      await rejectDialog.getByRole('button', { name: 'Confirm Rejection' }).click()
      await expect(rejectDialog).toBeHidden({ timeout: 20_000 })
    })

    await page.goto(`/dashboard/${member.id}/profile`)
    await expect(page.getByText(rejectionReason).first()).toBeVisible({ timeout: 15_000 })
  })
})
