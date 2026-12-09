# Production deployment (P5-05)

How a fresh production deployment is built from nothing, and how each release reaches it. Hosting:
**Vercel** (app), **Prisma Postgres** (database), **Cloudinary** (files), **Resend** (email),
**Paystack** (bank-name resolution), **GitHub Actions** (scheduler, CI).

## 1. Fresh deployment (once)

Do the steps in order; tick them in `release-checklist.md` → "Launch gate".

1. **Accounts.** Owner-controlled accounts with MFA on: Vercel, Prisma (Console), Cloudinary, Resend,
   Paystack, GitHub. No shared logins.
2. **Database.** In the Prisma Console create the production database in the region closest to
   Lagos that Prisma offers. Choose a plan **with point-in-time recovery** (Pro: 7 days;
   Business: 30 days — Free/Starter only have snapshots or nothing). Copy the direct connection
   string. Create a **separate** database for Vercel previews. See `backup-restore.md`.
3. **Cloudinary.** Production cloud, folder e.g. `crystal-kairos`; previews use another folder or
   cloud. Uploads are private (`authenticated` delivery); never switch a folder to public.
4. **Resend.** Verify the sending domain (`resend-domain-setup.md`), create a sending-only API key,
   add the webhook `https://<domain>/api/webhooks/resend` and copy its signing secret.
5. **Paystack.** Live secret key (used only for account-name resolution).
6. **Vercel project.** Import the GitHub repository; production branch = the branch the owner
   releases from (`dev` today, or `main` if the owner introduces one). Framework preset Next.js;
   build command stays `pnpm run build` (it runs `prisma generate`, migrations — see §3 — and
   `next build`). Node 22.
7. **Environment variables.** Set every variable in `environment.md` for **Production**, and test
   values for **Preview**. Then run `pnpm env:check` against the pulled production values.
8. **First deploy.** Deploy; the build applies every migration to the empty database. Check
   `pnpm db:migrate:status` (with the production `DATABASE_URL`, from a trusted machine) says
   "Database schema is up to date".
9. **Owner account.** From a trusted machine: `DATABASE_URL=<prod> pnpm owner:create` (asks for
   name, email and password; refuses if an owner exists). Sign in, enrol MFA immediately.
   **Do not run `pnpm db:seed` against production** (it refuses `NODE_ENV=production` and non-local
   hosts anyway).
10. **Configuration in the app** (owner): society settings (Settings → Society), the receiving bank
    account (Settings → Receiving accounts), loan term rates (Loans → Settings), savings plans,
    e-ajo groups, staff accounts with the permissions they need (each staff member enrols MFA on
    first sign-in).
11. **Scheduler.** GitHub secrets `SCHEDULER_APP_URL`, `CRON_SECRET`; run the "Scheduled jobs"
    workflow once by hand (`scheduler.md`); check Settings → Scheduled jobs.
12. **Backups.** Confirm automatic backups and PITR in the Prisma Console, then do the **restore
    drill** (`backup-restore.md`). This is a launch gate.
13. **Domain.** Add the custom domain in Vercel (HTTPS is automatic). `NEXTAUTH_URL` and
    `NEXT_PUBLIC_APP_URL` must use it.
14. **Smoke test** (release-checklist.md → "After every release").

A fresh deployment is reproducible from these steps alone; nothing else lives outside the
repository except the secrets.

## 2. Every release

1. The change is merged through a reviewed PR with CI green (`.github/workflows/ci.yml`: fresh
   database migrate + empty schema diff + seed + invariants + unit tests; browser E2E + typecheck).
2. Read the PR for `prisma/migrations/*`. If there is a migration: take a manual backup
   (`backup-restore.md`) and schedule the release outside the scheduler's run times (00:17 and
   06:47 Lagos, hourly at :07).
3. Release (Vercel deploys the production branch). Follow `release-checklist.md` → "Every release".
4. Rolling back the **app**: Vercel → Deployments → previous deployment → "Promote". Rolling back a
   **migration** is never done by editing or deleting it: write a new forward migration, or restore
   (`backup-restore.md`). See `CLAUDE.md` → "Database migrations".

## 3. Separating migrations from the app deploy

By default every build (preview and production) runs `prisma migrate deploy`
(`scripts/build-migrate.mjs`). That is simple, but a production build then changes the schema
before the new app is live, and a failed migration fails the deploy.

When practical (recommended once real members use the app), separate them:

1. GitHub → Settings → Environments → **production**: add the owner as required reviewer and the
   secret `PRODUCTION_DATABASE_URL` (direct connection string).
2. Vercel → Production environment: `SKIP_BUILD_MIGRATIONS=1`. Production builds then only **check**
   `prisma migrate status` and fail if a migration is pending, so a release can never run against an
   older schema. Previews keep migrating their own database.
3. For a release with a migration: backup → Actions → **Migrate production database** →
   `status` (read the pending list) → `deploy` (owner approves) → then release the app.

Migrations are written to be backward-compatible with the running app (add columns/tables first,
remove only in a later release), so applying them first is safe.

Keeping the database URL out of GitHub is a valid choice too: then leave `SKIP_BUILD_MIGRATIONS`
unset and keep migrating on build.

## 4. Failed deploy with a migration error

`P3009`, `P3018` or "already exists" in the build log: **stop** and follow `CLAUDE.md` →
"Database migrations" rule 7. Do not edit or rename migrations. The previous deployment stays live.
