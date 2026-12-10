/**
 * Production environment-variable inventory (P5-05). Pure and server-only by convention (it never
 * returns a value, only names and problems), so it is safe to show its result on the owner's
 * health page and in the release checklist output (`pnpm env:check`).
 *
 * Keep this list in step with `docs/operations/environment.md` and `.env.test.example`.
 */

export type EnvRequirement = 'required' | 'recommended' | 'optional'

export interface EnvVariable {
  name: string
  requirement: EnvRequirement
  /** True when the value is a secret: store it only in the hosting provider / password manager. */
  secret: boolean
  purpose: string
  /** Returns a problem (without the value) when the value is present but unusable. */
  validate?: (value: string, env: EnvSource) => string | null
}

export type EnvSource = Record<string, string | undefined>

const clean = (raw: string | undefined): string => (raw ? raw.replace(/^["']|["']$/g, '').trim() : '')

const isHttpsUrl = (value: string): boolean => {
  try {
    const u = new URL(value)
    return u.protocol === 'https:'
  } catch {
    return false
  }
}

export const ENV_INVENTORY: readonly EnvVariable[] = [
  // Database
  {
    name: 'DATABASE_URL',
    requirement: 'required',
    secret: true,
    purpose: 'PostgreSQL connection string (Prisma Postgres). The build runs `prisma migrate deploy` against it.',
    validate: (v) => (/^postgres(ql)?:\/\//.test(v) || v.startsWith('prisma+postgres://') ? null : 'is not a PostgreSQL URL'),
  },
  // Auth
  {
    name: 'AUTH_SECRET',
    requirement: 'required',
    secret: true,
    purpose: 'Auth.js session signing secret (`openssl rand -base64 32`). `NEXTAUTH_SECRET` is accepted instead.',
    validate: (v) => (v.length >= 32 ? null : 'is shorter than 32 characters'),
  },
  {
    name: 'NEXTAUTH_URL',
    requirement: 'required',
    secret: false,
    purpose: 'Public address of the app; Auth.js builds redirect URLs from it.',
    validate: (v) => (isHttpsUrl(v) ? null : 'must be an https:// address'),
  },
  {
    name: 'NEXT_PUBLIC_APP_URL',
    requirement: 'required',
    secret: false,
    purpose: 'Public address used in emails (set-password links, notification links).',
    validate: (v, env) => {
      if (!isHttpsUrl(v)) return 'must be an https:// address'
      const auth = clean(env.NEXTAUTH_URL)
      if (auth && isHttpsUrl(auth) && new URL(auth).origin !== new URL(v).origin) {
        return 'differs from NEXTAUTH_URL'
      }
      return null
    },
  },
  {
    name: 'MFA_ENCRYPTION_KEY',
    requirement: 'required',
    secret: true,
    purpose: 'AES-256 key for stored TOTP secrets (`openssl rand -base64 32`). Never rotate without a re-encryption plan.',
    validate: (v) => {
      try {
        return Buffer.from(v, 'base64').length === 32 ? null : 'is not a base64-encoded 32-byte key'
      } catch {
        return 'is not a base64-encoded 32-byte key'
      }
    },
  },
  // Storage
  { name: 'CLOUDINARY_CLOUD_NAME', requirement: 'required', secret: false, purpose: 'Cloudinary account (receipts, evidence, photos).' },
  { name: 'CLOUDINARY_API_KEY', requirement: 'required', secret: true, purpose: 'Cloudinary API key.' },
  { name: 'CLOUDINARY_API_SECRET', requirement: 'required', secret: true, purpose: 'Cloudinary API secret (signed private delivery).' },
  {
    name: 'CLOUDINARY_BASE_FOLDER',
    requirement: 'required',
    secret: false,
    purpose: 'Folder all uploads go under, e.g. `crystal-kairos` (never empty or `/`).',
    validate: (v) => (v.replace(/^\/+|\/+$/g, '') ? null : 'must not be empty or the root folder'),
  },
  // Email
  { name: 'RESEND_API_KEY', requirement: 'required', secret: true, purpose: 'Resend API key (sending access only).' },
  {
    name: 'EMAIL_FROM_ADDRESS',
    requirement: 'required',
    secret: false,
    purpose: 'Sender address on the verified Resend domain.',
    validate: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? null : 'is not an email address'),
  },
  { name: 'EMAIL_FROM_NAME', requirement: 'required', secret: false, purpose: 'Sender display name.' },
  { name: 'EMAIL_REPLY_TO', requirement: 'optional', secret: false, purpose: 'Reply-to address for member replies.' },
  {
    name: 'RESEND_WEBHOOK_SECRET',
    requirement: 'recommended',
    secret: true,
    purpose: 'Verifies Resend delivery webhooks (bounces/complaints). Without it bounces are not recorded.',
  },
  // Bank provider
  {
    name: 'PAYSTACK_SECRET_KEY',
    requirement: 'required',
    secret: true,
    purpose:
      'Paystack key for bank-account name resolution. When unset the app uses a deterministic MOCK resolver that accepts made-up accounts — never acceptable in production.',
  },
  // Scheduler
  {
    name: 'CRON_SECRET',
    requirement: 'required',
    secret: true,
    purpose: 'Bearer secret for `POST /api/cron/run` (same value as the GitHub Actions secret).',
    validate: (v) => (v.length >= 32 ? null : 'is shorter than 32 characters (the endpoint refuses every call)'),
  },
] as const

/** Server-only secrets must never be exposed to the browser bundle. */
const PUBLIC_SECRET_PATTERN = /SECRET|PRIVATE|PASSWORD|DATABASE_URL|API_KEY|ENCRYPTION_KEY|PAYSTACK|RESEND/

/** Variables that must not be set in production (test-only switches). */
const FORBIDDEN_IN_PRODUCTION = ['MOCK_SESSION_USER', 'RESEND_BASE_URL', 'SEED_ALLOW_REMOTE', 'E2E_TEST_PASSWORD'] as const

export interface EnvCheckResult {
  ok: boolean
  /** Required variables that are not set. */
  missing: string[]
  /** Recommended variables that are not set. */
  missingRecommended: string[]
  /** `NAME problem` lines; never contains a value. */
  invalid: string[]
  /** Things that are set but must not be (public secrets, test switches). */
  forbidden: string[]
}

/**
 * Checks an environment against the inventory. Returns names and problems only, never values.
 * `ok` is false when anything required is missing or invalid, or a forbidden variable is set.
 */
export function checkEnvironmentInventory(env: EnvSource): EnvCheckResult {
  const missing: string[] = []
  const missingRecommended: string[] = []
  const invalid: string[] = []
  const forbidden: string[] = []

  for (const v of ENV_INVENTORY) {
    let value = clean(env[v.name])
    if (!value && v.name === 'AUTH_SECRET') value = clean(env.NEXTAUTH_SECRET)
    if (!value) {
      if (v.requirement === 'required') missing.push(v.name)
      else if (v.requirement === 'recommended') missingRecommended.push(v.name)
      continue
    }
    const problem = v.validate?.(value, env) ?? null
    if (problem) invalid.push(`${v.name} ${problem}`)
  }

  for (const key of Object.keys(env)) {
    if (key.startsWith('NEXT_PUBLIC_') && PUBLIC_SECRET_PATTERN.test(key) && clean(env[key])) {
      forbidden.push(`${key} exposes a server secret to the browser`)
    }
  }
  for (const key of FORBIDDEN_IN_PRODUCTION) {
    if (clean(env[key])) forbidden.push(`${key} is a test-only switch`)
  }

  return {
    ok: missing.length === 0 && invalid.length === 0 && forbidden.length === 0,
    missing,
    missingRecommended,
    invalid,
    forbidden,
  }
}
