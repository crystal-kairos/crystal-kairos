import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { dbGetUserByEmail } from './db'
import { E2E_MOCK_PROVIDERS_URL, E2E_PASSWORD } from './constants'
import { generateNextTotpForUser } from './mfa'
import type { CapturedEmail } from './mock-providers'

export async function loginAs(
  page: Page,
  creds: { email: string; password?: string; totpSecret?: string },
) {
  const password = creds.password ?? E2E_PASSWORD
  await page.goto('/login')
  await page.locator('#login-email').fill(creds.email)
  await page.locator('#login-password').fill(password)
  await page.getByRole('button', { name: 'Login', exact: true }).click()

  // Wait for navigation away from /login (either /login/mfa, /security, /admin, or /dashboard/...)
  await page.waitForURL((url) => url.pathname !== '/login', { timeout: 25_000 })
  await waitForStreamedContent(page)

  if (new URL(page.url()).pathname.startsWith('/login/mfa')) {
    if (!creds.totpSecret) {
      throw new Error(`Unexpected MFA challenge for ${creds.email} with no totpSecret supplied.`)
    }
    const code = await generateNextTotpForUser(creds.email, creds.totpSecret)
    await page.locator('#mfa-code').fill(code)
    await page.getByRole('button', { name: 'Verify Code' }).click()
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 25_000 })
    await waitForStreamedContent(page)
  }
}

/**
 * While a server-rendered page streams in, React keeps the resolved content in a hidden
 * `<div hidden id="S:…">` until it reveals it, so for ~100–200 ms the same text, ids and inputs
 * exist twice in the DOM. Playwright's strict mode fails at once on the second (hidden) match
 * instead of retrying, so wait until React has moved the content into place.
 */
export async function waitForStreamedContent(page: Page) {
  // A boundary that ended in a redirect/error can leave an empty `S:` div behind (only a
  // `<template>` placeholder), which is harmless: wait only for copies holding real elements.
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('div[hidden][id^="S:"]')).every(
        (div) => !div.querySelector(':not(template)'),
      ),
    undefined,
    { timeout: 15_000 },
  )
}

/** Makes every `page.goto` wait for streamed content to settle (used by the `test` fixture). */
export function settleOnNavigation(page: Page): Page {
  const goto = page.goto.bind(page)
  page.goto = (async (...args: Parameters<Page['goto']>) => {
    const response = await goto(...args)
    await waitForStreamedContent(page)
    return response
  }) as Page['goto']
  return page
}

/**
 * Opens an isolated BrowserContext and signs in as the requested account.
 * Callers must `await ctx.close()` when done (e.g. inside `finally`).
 */
export async function withRoleSession<T>(
  browser: Browser,
  creds: { email: string; password?: string; totpSecret?: string },
  fn: (page: Page, context: BrowserContext) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext()
  const page = settleOnNavigation(await context.newPage())
  try {
    await loginAs(page, creds)
    return await fn(page, context)
  } finally {
    await context.close()
  }
}

/**
 * Completes the shared `StepUpDialog` ("Confirm it's you") when it appears.
 */
export async function completeStepUp(
  page: Page,
  opts: { email: string; totpSecret?: string; password?: string },
) {
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await expect(dialog).toBeVisible({ timeout: 15_000 })

  const input = dialog.locator('#step-up-input')
  // StepUpDialog loads the active method (MFA vs PASSWORD) asynchronously before enabling the input.
  await expect(input).toBeEnabled({ timeout: 15_000 })
  const inputType = await input.getAttribute('type')
  if (inputType === 'password') {
    await input.fill(opts.password ?? E2E_PASSWORD)
  } else {
    if (!opts.totpSecret) {
      throw new Error(`Step-up requested MFA code for ${opts.email} but no totpSecret was provided.`)
    }
    const code = await generateNextTotpForUser(opts.email, opts.totpSecret)
    await input.fill(code)
  }

  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 20_000 })
}

/**
 * Polls the local mock Resend server until an email matching `predicate` is captured.
 */
export async function waitForMockEmail(
  predicate: (email: CapturedEmail) => boolean,
  timeoutMs = 15_000,
): Promise<CapturedEmail> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(`${E2E_MOCK_PROVIDERS_URL}/__e2e/emails`)
    if (res.ok) {
      const data = (await res.json()) as { emails: CapturedEmail[] }
      const match = [...data.emails].reverse().find(predicate)
      if (match) return match
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('Timed out waiting for expected mock email.')
}

export async function clearMockEmails(): Promise<void> {
  await fetch(`${E2E_MOCK_PROVIDERS_URL}/__e2e/emails`, { method: 'DELETE' }).catch(() => {})
}

export async function getUserByEmail(email: string) {
  return dbGetUserByEmail(email)
}

export function lagosTodayString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

export function lagosOffsetDateString(days: number): string {
  const today = lagosTodayString()
  const dt = new Date(`${today}T00:00:00.000Z`)
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}
