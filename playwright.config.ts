import 'dotenv/config'
import { defineConfig, devices } from '@playwright/test'

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000'
const MOCK_PORT = process.env.E2E_MOCK_PROVIDERS_PORT || '4010'
const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'test-cloud'
const CLOUD_KEY = process.env.CLOUDINARY_API_KEY || 'test-api-key'
const CLOUD_SECRET = process.env.CLOUDINARY_API_SECRET || 'test-api-secret'

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    timezoneId: 'Africa/Lagos',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx e2e/support/mock-providers.ts',
      url: `http://127.0.0.1:${MOCK_PORT}/__e2e/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        ...process.env,
        E2E_MOCK_PROVIDERS_PORT: MOCK_PORT,
      },
    },
    {
      command: process.env.E2E_SERVER_COMMAND || 'pnpm exec next start -p 3000',
      url: `${BASE_URL}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        TZ: 'Africa/Lagos',
        AUTH_TRUST_HOST: 'true',
        AUTH_URL: BASE_URL,
        NEXTAUTH_URL: BASE_URL,
        NEXT_PUBLIC_APP_URL: BASE_URL,
        CLOUDINARY_CLOUD_NAME: CLOUD_NAME,
        CLOUDINARY_API_KEY: CLOUD_KEY,
        CLOUDINARY_API_SECRET: CLOUD_SECRET,
        CLOUDINARY_BASE_FOLDER: process.env.CLOUDINARY_BASE_FOLDER || 'crystal-kairos',
        CLOUDINARY_URL: `cloudinary://${CLOUD_KEY}:${CLOUD_SECRET}@${CLOUD_NAME}?upload_prefix=http://127.0.0.1:${MOCK_PORT}/cloudinary`,
        RESEND_API_KEY: process.env.RESEND_API_KEY || 're_e2e_dummy_key',
        RESEND_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/resend`,
        EMAIL_FROM_ADDRESS: process.env.EMAIL_FROM_ADDRESS || 'notifications@crystalkairos.com',
        EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME || 'Crystal Kairos',
        MFA_ENCRYPTION_KEY:
          process.env.MFA_ENCRYPTION_KEY || 'Y2ktb25seS1tZmEta2V5LTAwMDAwMDAwMDAwMDAwMDA=',
        MFA_EPOCH_TOLERANCE_SECONDS: '300',
        CRON_SECRET:
          process.env.CRON_SECRET || 'test-cron-secret-0123456789abcdef0123456789abcdef',
      },
    },
  ],
})
