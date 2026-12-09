# Database backup and restore (P5-04, P5-05)

The PostgreSQL database (**Prisma Postgres**, owner decision 2026-12-09) holds every member,
payment and journal entry; the files (receipts, photos, evidence, consent PDFs, settlement
documents) are in Cloudinary. Automatic backups with point-in-time recovery and a **tested restore
drill are a launch gate** (guide P5-05): no real member data enters the system before both are done
and signed off in `release-checklist.md`.

## What to back up

| What | Where | How |
|---|---|---|
| Database | Prisma Postgres (`DATABASE_URL`) | automatic snapshots + point-in-time recovery (PITR) **and** a `pg_dump` you keep before risky steps |
| Files | Cloudinary (`CLOUDINARY_BASE_FOLDER`) | Cloudinary backup add-on, or a periodic export of the folder |
| Secrets | Vercel env vars, GitHub secrets | the owner's password manager (`environment.md`) |

## Automatic backups (Prisma Postgres)

What Prisma documents (December 2026 — re-check in the Prisma Console before launch, plans change):

- **Snapshots** are created automatically on the Starter, Pro and Business plans and are listed in
  the database's **Backups** tab; a snapshot can be restored or exported with `pg_dump`.
- **Point-in-time recovery** restores to any moment within the window: **7 days on Pro**, **30 days
  on Business/Enterprise**; **not available on Free or Starter**. Some older databases do not
  support it — create the production database fresh. A restore creates a **new** database; the
  original keeps running.
- Restoring: Prisma Console → the database → **Point in time** (choose date and time) or
  **Backups** (choose a snapshot).

Requirement for launch: a plan **with PITR** (Pro at least; Business if 30 days is wanted). Record
the plan, the PITR window and the snapshot retention in the sign-off table of
`release-checklist.md`. Check monthly that the newest snapshot is less than 24 hours old.

## Manual backup (before a migration, an import or a bulk change)

Run from a trusted machine with PostgreSQL 16 client tools, using the **direct** (non-pooled)
connection string.

```bash
pg_dump --format=custom --no-owner --no-privileges --file "crystal-kairos-$(date +%Y%m%d-%H%M).dump" "$DATABASE_URL"
```

- The dump contains personal and financial data: store it encrypted, never in the project folder,
  `public/`, Git, email or chat. Delete old dumps on a schedule (keep the last 3 release dumps).
- Check the dump is readable: `pg_restore --list crystal-kairos-YYYYMMDD-HHMM.dump | head`.

## Restore drill (before launch, then every quarter)

Restore into a **new, empty** database — never over the live one. Do it once from a PITR restore
and once from a `pg_dump`, so both paths are known to work.

1. Create the restore target:
   - **PITR:** Prisma Console → Point in time → pick a time ~1 hour ago → a new database is created;
     copy its connection string as `RESTORE_DATABASE_URL`; or
   - **Dump:** create an empty database (Prisma Console, or a local PostgreSQL 16) and
     `pg_restore --no-owner --no-privileges --dbname "$RESTORE_DATABASE_URL" crystal-kairos-YYYYMMDD-HHMM.dump`.
2. Run the checks (from a trusted machine; the output can name members, so never paste it anywhere
   public):

```bash
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm prisma migrate status
```

```bash
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm invariants:check
```

```bash
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm reconcile:ledger
```

   `migrate status` must say "Database schema is up to date"; `invariants:check` must exit 0;
   `reconcile:ledger` prints a balanced trial balance.
3. Compare with the live app: member count, one member's wallet balance, the trial-balance total,
   the latest confirmed payment number.
4. Record in `release-checklist.md` (drill log): date, restore type, restore point, how long it took
   (this is your real recovery time), the three check results, who did it.
5. Delete the restore database.

## Real restore (incident)

1. Put the app in maintenance: disable the "Scheduled jobs" workflow (GitHub → Actions → … →
   Disable), tell staff to stop confirming receipts and paying out.
2. Decide the restore point with the owner (just before the damage). Note every receipt, payment,
   payout and member change made after it — they must be re-entered from bank statements and
   staff notes afterwards.
3. Restore into a **new** database (PITR or snapshot) as in the drill, run the three checks.
4. Point production at it: Vercel → Production `DATABASE_URL` (and the GitHub `production`
   environment secret if used) → redeploy. Keep the old database untouched for investigation.
5. Re-enable the scheduler; the jobs catch up by themselves (`scheduled-jobs.md`).
6. Reconcile the bank account for the gap (`payment-reconciliation.md`) and re-enter what was lost
   through the normal flows (receipts confirmed with their real value dates).
7. Write the incident record (`incident-response.md`).

## Files (Cloudinary)

Database rows point at Cloudinary files by `publicId`. A database restore does not delete files; a
lost Cloudinary file cannot be recovered from the database. Turn on Cloudinary's backup option for
the production folder (or export it monthly) and never delete files by hand in the Cloudinary
console: receipts and consent evidence are financial records.

## Rules

- Never run `prisma migrate reset`, `prisma db push` or the seed against a shared or production
  database. Only `prisma migrate deploy` (done by the build or the migration workflow).
- A failed migration is never fixed by editing the migration: see "Database migrations" in `CLAUDE.md`.
