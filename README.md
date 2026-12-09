# Crystal Kairos

Web app for a Nigerian cooperative society: savings, loans with guarantors, e-ajo, member wallets,
offline payments confirmed from uploaded receipts, a double-entry ledger, recovery and settlement.

Stack: Next.js 16 (App Router), React 19, TypeScript, Prisma 7 on PostgreSQL (Prisma Postgres in
production), Auth.js v5 with MFA, Cloudinary (private files), Resend (email), Paystack (bank-name
resolution), Vercel hosting, GitHub Actions (CI and scheduler). Developer rules: `CLAUDE.md`,
`AGENTS.md`; plan: `crystal_kairos_implementation_guide_v2.md`; decisions: `docs/decisions/`.

## Local development

```bash
pnpm install
```

Create `.env` from `.env.test.example` (dummy values only), start PostgreSQL 16 and run:

```bash
pnpm prisma migrate deploy
```

```bash
pnpm db:seed
```

```bash
pnpm dev
```

Checks: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm test:e2e` (Playwright), `pnpm exec next build`.
Full local setup and testing notes: `CLAUDE.md` → "Local setup".

## Operating the platform (P5-05)

Start with the **release checklist**; the other runbooks are linked from it.

| Document | For |
|---|---|
| [`release-checklist.md`](docs/operations/release-checklist.md) | Launch gate (sign-offs, backups, restore drill), every-release and quarterly checks |
| [`deployment.md`](docs/operations/deployment.md) | Reproducible fresh deployment, releases, separating migrations from the app deploy |
| [`environment.md`](docs/operations/environment.md) | Every production variable and secret, `pnpm env:check`, rotation |
| [`backup-restore.md`](docs/operations/backup-restore.md) | Prisma Postgres backups and PITR, manual dumps, restore drill, real restore |
| [`scheduled-jobs.md`](docs/operations/scheduled-jobs.md) / [`scheduler.md`](docs/operations/scheduler.md) | Scheduler health, catch-up, failed jobs / setup and job list |
| [`payment-review.md`](docs/operations/payment-review.md) | Reviewing receipts and payouts |
| [`payment-reconciliation.md`](docs/operations/payment-reconciliation.md) | Daily/monthly bank reconciliation, unidentified deposits, corrections by reversal |
| [`runbooks.md`](docs/operations/runbooks.md) | Unidentified deposit, reversal, recovery case, death/exit settlement |
| [`incident-response.md`](docs/operations/incident-response.md) | Monitoring signals, unauthorised transactions, compromised accounts, MFA resets, outages |
| [`security-review.md`](docs/operations/security-review.md) | Security controls and open findings |
| [`data-protection.md`](docs/operations/data-protection.md) | Data-protection baseline, processors, retention, data-subject requests |
| [`member-import.md`](docs/operations/member-import.md), [`resend-domain-setup.md`](docs/operations/resend-domain-setup.md), [`performance.md`](docs/operations/performance.md), [`live-refresh.md`](docs/operations/live-refresh.md) | Import, email domain, query performance, live refresh |

Monitoring is in the app: the owner's dashboard shows notices, and **Settings → System health**
(`/admin/settings/health`) lists failed jobs, email failures, repeated receipt rejections, refused
unbalanced ledger postings, Cloudinary failures, unusual sign-in activity and missing production
settings — counts only, no personal data.

Useful commands: `pnpm env:check`, `pnpm db:migrate:status`, `pnpm invariants:check`,
`pnpm reconcile:ledger`, `pnpm owner:create`, `pnpm import:members`.

## Email delivery (Resend)

Crystal Kairos uses **Resend** for transactional email delivery.

- Configuration requires `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, and optional `EMAIL_REPLY_TO`.
- Signed delivery events are handled via `/api/webhooks/resend` using `RESEND_WEBHOOK_SECRET`.
- See [`docs/operations/resend-domain-setup.md`](docs/operations/resend-domain-setup.md) for full DNS and domain verification instructions.
- Manual smoke testing can be executed with `pnpm tsx scripts/smoke-resend-email.ts <recipient>`.

### Scheduled jobs (P4-04)

- Penalties, interest, reminders and other daily work run through `POST /api/cron/run`, protected by `CRON_SECRET`.
- A GitHub Actions workflow (`.github/workflows/scheduler.yml`) calls it daily and hourly. Setup, job order and
  monitoring: [`docs/operations/scheduler.md`](docs/operations/scheduler.md).

## Database, seed and data tools (P5-04)

- Schema changes are **forward migrations** (`prisma/migrations`, applied by `prisma migrate deploy` in the build).
  Legacy prototype tables were moved to the `legacy_archive` schema, which the app does not read.
- `pnpm db:seed` fills a **local, fresh** database with safe example configuration only: the OWNER and one ADMIN
  (no passwords — the seed prints one-time set-password links), default society settings, an inactive placeholder
  receiving account, example loan term rates (1–12 months), an example savings plan and one e-ajo group with a slot
  policy for every slot. It never creates members or money, refuses `NODE_ENV=production` and refuses a non-local
  database unless `SEED_ALLOW_REMOTE=1`.
- `pnpm import:members` imports existing members and wallet opening balances from CSV (dry run by default, OWNER
  approval, idempotent): [`docs/operations/member-import.md`](docs/operations/member-import.md).
- `pnpm reconcile:ledger` prints the trial balance and compares an import file with the ledger; `pnpm invariants:check`
  runs the financial invariants (read-only; exit 1 on any violation). Both belong to the pre-release checklist.
- Backups and the restore drill: [`docs/operations/backup-restore.md`](docs/operations/backup-restore.md).
- `scratch/` holds manual developer scripts, not tests (see `scratch/README.md`); the test suites are in `tests/`.
