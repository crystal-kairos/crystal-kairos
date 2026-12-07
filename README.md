This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Email Delivery (Resend)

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

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

