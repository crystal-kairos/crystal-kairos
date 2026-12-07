# Database backup and restore (P5-04)

The PostgreSQL database holds every member, payment and journal entry; the files (receipts, photos,
evidence) are in Cloudinary. Back up before every risky step (migration, import, bulk change) and keep
automatic backups running. P5-05 adds the launch checklist and the restore drill sign-off; this page
is the procedure.

## What to back up

| What | Where | How |
|---|---|---|
| Database | hosted PostgreSQL (`DATABASE_URL`) | provider snapshots **and** a `pg_dump` you keep |
| Files | Cloudinary (`CLOUDINARY_BASE_FOLDER`) | Cloudinary backup add-on or periodic export |
| Secrets | Vercel env vars, GitHub secrets | stored in the owner's password manager |

## Automatic backups

Turn on the hosting provider's daily snapshots / point-in-time recovery for the production database
and keep at least 7 days (30 recommended). Check monthly that the newest snapshot is less than 24 hours
old.

## Manual backup (before a migration or import)

Run from a trusted machine with PostgreSQL 16 client tools. Use the **direct** (non-pooled) connection
string.

```bash
pg_dump --format=custom --no-owner --no-privileges --file "crystal-kairos-$(date +%Y%m%d-%H%M).dump" "$DATABASE_URL"
```

- The dump contains personal and financial data: store it encrypted, never in the project folder,
  `public/`, Git, email or chat. Delete old dumps on a schedule.
- Check the dump is readable: `pg_restore --list crystal-kairos-YYYYMMDD-HHMM.dump | head`.

## Restore drill (do it before launch, then every quarter)

Restore into a **new, empty** database — never over the live one.

```bash
createdb crystal_kairos_restore_test            # or create a new database at the provider
pg_restore --no-owner --no-privileges --dbname "$RESTORE_DATABASE_URL" crystal-kairos-YYYYMMDD-HHMM.dump
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm prisma migrate status     # must say "Database schema is up to date"
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm invariants:check          # exit 0
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm reconcile:ledger          # journal balances
```

Compare a few numbers with the live app (member count, a member's wallet, the trial balance total).
Record the date, the dump used, how long the restore took and the results. Then drop the restore
database.

## Real restore (incident)

1. Put the app in maintenance (pause the GitHub Actions scheduler, stop accepting changes).
2. Decide the restore point with the owner; note every payment/receipt made after it — they must be
   re-entered from bank statements afterwards.
3. Restore into a **new** database as in the drill, run the three checks, then point `DATABASE_URL`
   (Vercel production env) at it and redeploy.
4. Re-enable the scheduler; the jobs catch up by themselves (docs/operations/scheduler.md).
5. Reconcile the bank account for the gap (`/admin/reconciliation`).

## Rules

- Never run `prisma migrate reset`, `prisma db push` or the seed against a shared or production
  database. Only `prisma migrate deploy` (done by the build).
- A failed migration is never fixed by editing the migration: see "Database migrations" in `CLAUDE.md`.
