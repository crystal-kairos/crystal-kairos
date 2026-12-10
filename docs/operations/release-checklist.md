# Release checklist (P5-05)

Two parts: the **launch gate** (once, before any real member data or money enters the app) and the
checks for **every release**. The owner walks through them, ticks each line and signs the tables
at the end. Commands run from a trusted machine with the production `DATABASE_URL` only where
stated; never paste their output into chat, email or tickets (it can name members).

## A. Launch gate (all must be ticked before go-live)

### A1. Cooperative sign-offs

- [ ] The **accountant** approved Appendix C (worked examples) and the chart of accounts
      (confirmed by the owner before wave 1, 2026-11; re-confirm against the final build).
- [ ] The **owner reviewed Appendix B** (reviewer assumptions `A-xx`) after the testing iteration,
      and `docs/decisions/open-questions.md` has no open item that blocks launch.
- [ ] **Counsel / the cooperative** reviewed the bye-law support for: loan interest, late penalties,
      set-off against members' savings, guarantor recovery from the guarantor's savings, settlement
      on death/exit.
- [ ] **Counsel** supplied the **privacy policy and terms of service**; they are published on public
      pages, linked from the landing-page footer and the registration step, and the recorded notice
      version matches the published text (security-review F-04; owner, 2026-12-09).
- [ ] **OQ-38 decided** by the society's owners: which opening balances the member import brings in,
      and how the opening cash entry is recorded. Until then **no real import is applied**
      (`member-import.md`, deferred by the owner on 2026-12-07).
- [ ] Data-protection decisions in `data-protection.md` (retention periods, processor terms,
      data-subject request deadlines) confirmed by the client/counsel (D-21).

### A2. Platform

- [ ] Fresh production deployment built from `deployment.md` §1 alone (reproducible).
- [ ] `pnpm env:check --file <pulled production env>` → `OK` (`environment.md`). In particular
      `PAYSTACK_SECRET_KEY` is set (otherwise a mock bank resolver accepts made-up accounts).
- [ ] Prisma Postgres plan **with point-in-time recovery** confirmed in the Console; plan, PITR window
      and snapshot retention recorded below (`backup-restore.md`).
- [ ] **Restore drill passed** (PITR restore and `pg_dump` restore, three checks green), recorded in
      the drill log below. *Release gate — guide P5-05.*
- [ ] Cloudinary backup/export for the production folder turned on.
- [ ] Resend domain verified, webhook set and signed (`resend-domain-setup.md`); a test email
      delivered and a bounce recorded.
- [ ] Scheduler set up; one manual daily run green; Settings → Scheduled jobs all **OK**
      (`scheduler.md`, `scheduled-jobs.md`).
- [ ] Settings → **System health**: "Nothing needs attention" (configuration checked in production).
- [ ] Owner account created with `pnpm owner:create`, MFA enrolled, **backup codes stored sealed
      offline**; no seed data in production.
- [ ] Staff accounts created with least privilege; every staff member enrolled MFA and saved backup
      codes; dual control possible (at least two eligible staff, or the owner accepts
      `SINGLE_OPERATOR`).
- [ ] Society settings, receiving bank account, loan term rates, savings plans and e-ajo groups
      configured and checked by a second person.
- [ ] Security review findings marked **launch blocker** resolved: F-04 (privacy/terms); F-05
      decided (`security-review.md`). (F-01, account-security screens, is resolved.)
- [ ] `pnpm invariants:check` and `pnpm reconcile:ledger` against production exit 0 (empty or
      configuration-only database).
- [ ] Staff walked through `payment-review.md`, `payment-reconciliation.md`, `runbooks.md`,
      `incident-response.md`.
- [ ] A dry run with test members on a **preview** deployment: register → approve → receipt →
      confirm → savings/loan/e-ajo → reversal → reconciliation (the e2e suite covers these;
      `pnpm test:e2e` green on the release commit).

## B. Every release

Before:

- [ ] The PR is reviewed and merged; CI green (database job + browser e2e + typecheck).
- [ ] `pnpm audit --prod` reviewed (no unaddressed high/critical advisories).
- [ ] If the release has a migration: read it (forward-only, backward-compatible with the running
      app); **manual backup** taken (`backup-restore.md`); if migrations are separated, run the
      "Migrate production database" workflow (`status`, then `deploy`) first (`deployment.md` §3).
- [ ] New environment variables (if any) are set in Vercel Production and `pnpm env:check` is OK.
- [ ] Release outside scheduler run times (00:17, 06:47 Lagos; hourly at :07).

After (smoke test, 10 minutes):

- [ ] The site loads over HTTPS; sign in as owner (MFA) and as a test member.
- [ ] `pnpm db:migrate:status` (production) → up to date.
- [ ] `pnpm invariants:check` and `pnpm reconcile:ledger` (production, trusted machine) exit 0.
- [ ] Settings → System health: nothing new; Settings → Scheduled jobs: OK.
- [ ] Open a receipt file and a consent PDF (Cloudinary delivery works).
- [ ] Send a test email from Notifications → Templates ("test to myself").
- [ ] Watch Vercel logs for errors for 15 minutes.
- [ ] After a schema migration with a large table change: re-run `scripts/perf/query-plans.sql` on a
      production-sized restore (`performance.md`).

Rollback: promote the previous Vercel deployment; never edit or delete a migration
(`deployment.md` §2).

## C. Quarterly

- [ ] Restore drill (`backup-restore.md`), logged below.
- [ ] Permission review: each staff member's grants; leavers deactivated.
- [ ] Secret review: rotate anything shared with someone who left (`environment.md`).
- [ ] Security review checklist (`security-review.md` §3).

## D. Records

### Backup configuration

| Date | Prisma plan | PITR window | Snapshot retention | Cloudinary backup | Checked by |
|---|---|---|---|---|---|
| | | | | | |

### Restore drill log

| Date | Type (PITR / dump) | Restore point | Duration | migrate status | invariants | reconcile | Done by |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

### Sign-off

| Item | Name | Role | Date | Signature |
|---|---|---|---|---|
| Accountant — Appendix C and chart of accounts | | Accountant | | |
| Owner — Appendix B assumptions reviewed | | Owner | | |
| Counsel — bye-law support (interest, penalties, set-off, guarantor recovery) | | Counsel | | |
| Counsel — privacy policy, terms, data-protection decisions | | Counsel | | |
| Society owners — OQ-38 opening balances | | Owner | | |
| Restore drill passed | | Owner | | |
| Launch gate complete (sections A1, A2) | | Owner | | |
