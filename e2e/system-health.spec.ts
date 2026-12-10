import { test, expect } from './support/test'
import { E2E_STAFF } from './support/constants'
import { loginAs } from './support/helpers'

/** P5-05: baseline security headers, and the owner-only System health page and dashboard notice. */
test.describe('Launch readiness: security headers and system health', () => {
  test('every page carries the baseline security headers', async ({ request }) => {
    const res = await request.get('/login')
    expect(res.status()).toBe(200)
    const h = res.headers()
    expect(h['x-frame-options']).toBe('DENY')
    expect(h['x-content-type-options']).toBe('nosniff')
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(h['strict-transport-security']).toMatch(/^max-age=\d+/)
    expect(h['x-powered-by']).toBeUndefined()
  })

  test('the owner sees System health (with the e2e test configuration flagged); an admin does not', async ({ page, browser }) => {
    await loginAs(page, { email: E2E_STAFF.owner.email, totpSecret: E2E_STAFF.owner.totpSecret })
    await page.goto('/admin/settings/health')
    await expect(page.getByRole('heading', { name: 'System health' })).toBeVisible()
    // `next start` runs with NODE_ENV=production, so the environment check runs; the e2e server has no
    // Paystack key and uses test-only switches, which must be reported by name.
    const issues = page.getByRole('list', { name: 'Issues' })
    await expect(issues).toContainText('PAYSTACK_SECRET_KEY')
    await expect(page.getByText('Unbalanced postings refused')).toBeVisible()

    // The same configuration problem is on the owner's dashboard, linking to the page.
    await page.goto('/admin')
    await expect(page.getByRole('link', { name: 'Open system health' })).toBeVisible()

    const ctx = await browser.newContext()
    const adminPage = await ctx.newPage()
    try {
      await loginAs(adminPage, { email: E2E_STAFF.admin1.email, totpSecret: E2E_STAFF.admin1.totpSecret })
      await adminPage.goto('/admin/settings/health')
      await expect(adminPage.getByText('Only the cooperative owner can perform this action.')).toBeVisible()
      await adminPage.goto('/admin')
      await expect(adminPage.getByRole('link', { name: 'Open system health' })).toHaveCount(0)
    } finally {
      await ctx.close()
    }
  })
})
