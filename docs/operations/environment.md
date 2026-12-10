# Environment variables and secrets (P5-05)

Every variable the production app needs, where it is set and how to check it. The machine-readable
list is `lib/config/env-inventory.ts`; `pnpm env:check` and the owner's **System health** page
(`/admin/settings/health`) use it and only ever print **names**, never values.

## Where secrets live

| Place | What | Who |
|---|---|---|
| Vercel → Project → Settings → Environment Variables → **Production** | every variable below | owner |
| Vercel → **Preview** | the same names, with **test** values (separate preview database, Cloudinary test folder, Resend test key, no Paystack live key) | owner |
| GitHub → Settings → Secrets and variables → Actions | `SCHEDULER_APP_URL`, `CRON_SECRET` (scheduler); optional `production` environment secret `PRODUCTION_DATABASE_URL` (see `deployment.md`) | owner |
| Owner's password manager | a copy of every production secret, the Prisma Postgres, Cloudinary, Resend, Paystack, Vercel and GitHub logins with MFA | owner |

Never put a production value in `.env` files in the repository, in chat, email or a ticket. `.env*`
files are git-ignored; `.env.test.example` holds **test-only** dummy values.

## Inventory

| Variable | Needed | Secret | Purpose / rule |
|---|---|---|---|
| `DATABASE_URL` | required | yes | Prisma Postgres connection string. Use the direct (non-pooled) string for `pg_dump` and migrations. |
| `AUTH_SECRET` (or `NEXTAUTH_SECRET`) | required | yes | Auth.js signing secret, ≥ 32 characters (`openssl rand -base64 32`). Rotating it signs everyone out. |
| `NEXTAUTH_URL` | required | no | `https://` production address. |
| `NEXT_PUBLIC_APP_URL` | required | no | Same origin as `NEXTAUTH_URL`; used in email links. |
| `MFA_ENCRYPTION_KEY` | required | yes | Base64 32-byte key encrypting TOTP secrets. **Never rotate or lose it**: every staff MFA would have to be reset. |
| `CLOUDINARY_CLOUD_NAME` | required | no | Cloudinary account. |
| `CLOUDINARY_API_KEY` | required | yes | Cloudinary key. |
| `CLOUDINARY_API_SECRET` | required | yes | Cloudinary secret (signs private delivery URLs). |
| `CLOUDINARY_BASE_FOLDER` | required | no | e.g. `crystal-kairos` (not empty, not `/`). Use a different folder for previews. |
| `RESEND_API_KEY` | required | yes | Resend key with sending access only. |
| `EMAIL_FROM_ADDRESS` | required | no | Address on the verified domain (`resend-domain-setup.md`). |
| `EMAIL_FROM_NAME` | required | no | Sender name. |
| `EMAIL_REPLY_TO` | optional | no | Where member replies go. |
| `RESEND_WEBHOOK_SECRET` | recommended | yes | Verifies delivery webhooks; without it bounces are not recorded. |
| `PAYSTACK_SECRET_KEY` | **required** | yes | Bank-account name resolution. **When unset the app silently uses a mock resolver that accepts made-up accounts** — a launch blocker. |
| `CRON_SECRET` | required | yes | ≥ 32 characters; same value as the GitHub secret (`scheduler.md`). |
| `SKIP_BUILD_MIGRATIONS` | optional | no | `1` in Production only, if migrations are run by the separate workflow (`deployment.md`). |

**Must not be set in production:** any `NEXT_PUBLIC_*` name containing `SECRET`, `PASSWORD`,
`API_KEY`, `DATABASE_URL`, `ENCRYPTION_KEY`, `PAYSTACK` or `RESEND`; and the test switches
`MOCK_SESSION_USER`, `RESEND_BASE_URL`, `SEED_ALLOW_REMOTE`, `E2E_TEST_PASSWORD`.
`pnpm env:check` fails on them.

## Checking the production environment

On a trusted machine (never in CI — the pulled file holds every secret):

```bash
vercel env pull /tmp/ck-prod.env --environment=production
```

```bash
pnpm env:check --file /tmp/ck-prod.env
```

```bash
rm -P /tmp/ck-prod.env 2>/dev/null || shred -u /tmp/ck-prod.env
```

Exit code 0 and `OK: the environment is complete.` is a release-checklist item. After launch the
System health page shows the same check for the running deployment.

## Rotating a secret

| Secret | How | Side effects |
|---|---|---|
| `AUTH_SECRET` | new value in Vercel, redeploy | everyone is signed out |
| `CRON_SECRET` | Vercel (redeploy), then GitHub | scheduler calls fail 403 in between; the next run catches up |
| `RESEND_API_KEY`, `PAYSTACK_SECRET_KEY`, Cloudinary key/secret | create the new key at the provider, set it in Vercel, redeploy, then revoke the old key | none |
| `RESEND_WEBHOOK_SECRET` | rotate in Resend's webhook settings, then Vercel | webhooks in between are refused and retried by Resend |
| `DATABASE_URL` password | rotate in Prisma Postgres, update Vercel (and the GitHub `production` environment), redeploy | brief errors until the redeploy finishes |
| `MFA_ENCRYPTION_KEY` | **do not rotate** unless it leaked; then every staff MFA must be reset (incident-response.md) | all TOTP secrets become unreadable |

Rotate immediately after a suspected leak (incident-response.md, "Leaked secret"), and when a person
with access leaves.
