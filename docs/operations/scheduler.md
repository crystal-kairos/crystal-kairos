# Scheduled jobs (P4-04)

Penalties, interest, reminders, maturity and similar work must happen even when nobody is logged in.
The app exposes one protected endpoint; an outside scheduler calls it. Every job **catches up by
itself**: if the scheduler is down for three days, the next run back-fills those days exactly once.

## Choice of scheduler (owner decision, wave 5 gate, 2026-12-03)

**GitHub Actions** (`.github/workflows/scheduler.yml`) calls `POST /api/cron/run` on the production
app:

| Schedule (UTC) | Lagos time | What |
|---|---|---|
| `17 23 * * *` | 00:17 daily | Daily run (all jobs, in order) |
| `47 5 * * *` | 06:47 daily | Safety re-run: finishes anything left over; a no-op when the first run succeeded |
| `7 * * * *` | every hour at :07 | Email dispatch: sends queued emails and retries failed ones |

Why: GitHub Actions can call the endpoint repeatedly until the work is done (`hasMore`), costs nothing
extra, logs every run and emails the repository owner when a run fails. Vercel Cron sends `GET` with
one call per tick (no "call again until done"), and on the Hobby plan only once a day. GitHub
schedules can start a few minutes late; the jobs do not depend on the exact minute.

Usage: the hourly run takes under a minute, so it uses roughly 750 of the 2,000 free Actions minutes a
month on a private repository (plus ~60 for the daily runs). GitHub pauses scheduled workflows of a
**public** repository after 60 days without commits; re-enable it on the Actions tab if that happens.

## Setup

1. Create a long random secret: `openssl rand -hex 32`.
2. In Vercel → Project → Settings → Environment Variables (Production), add `CRON_SECRET` with that value
   and redeploy. The endpoint refuses every call (HTTP 503) while it is missing or shorter than 32
   characters.
3. In GitHub → repository → Settings → Secrets and variables → Actions → **Secrets**, add:
   - `SCHEDULER_APP_URL` — the production address, e.g. `https://www.crystalkairos.com` (no trailing `/`)
   - `CRON_SECRET` — the same value as in Vercel.
4. Actions tab → "Scheduled jobs" → **Run workflow** (set `daily`) once and check the log, then
   Admin → Settings → **Scheduled jobs** (owner only) shows each job's last success.

Rotating the secret: change it in Vercel (redeploy), then in GitHub. Calls in between fail with 403.

Use the production URL. Preview deployments use their own databases and may be behind Vercel's
deployment protection; do not point the scheduler at them.

## The endpoint

`POST /api/cron/run`, header `Authorization: Bearer <CRON_SECRET>`, optional JSON body:

```json
{ "set": "daily" | "frequent", "job": "penalties", "force": true }
```

- No/garbled `Authorization` → 401; wrong secret → 403 (compared in constant time); nothing runs.
- Any other method → 405. The date the jobs work as of is always today in Africa/Lagos; the caller
  cannot choose it (or members) — those options exist only for tests.
- Response: `{ asOf, processed, failed, hasMore, busy, jobs: [{ job, runKey, status, processed, failed, error? }] }`.
  Each call works for about 45 seconds (`maxDuration` 60 s), saves where it stopped, and returns
  `hasMore: true`; the workflow calls again until it is `false` (at most 40 calls per run).
- `force: true` re-runs jobs that already finished today. Safe (every job is idempotent) but normally
  unnecessary.

Manual run from a terminal:

```bash
curl -X POST "$APP_URL/api/cron/run" -H "Authorization: Bearer $CRON_SECRET" -H 'Content-Type: application/json' -d '{"job":"due-reminders"}'
```

## Jobs and order of the daily run

Registry: `lib/jobs/registry.ts` (`JOBS`). The job functions are in `lib/jobs/*.job.ts`.

| # | Job | Does | Moves money? |
|---|---|---|---|
| 1 | `interest-recognition` | Loan interest income on each instalment's due date | No (ledger only) |
| 2 | `wallet-auto-apply` | Wallet money → due loans, then due e-ajo (never savings, never recovery) | Yes — wallet → obligation only |
| 3 | `penalties` | Loan/e-ajo late penalties (cap, review shield, value dates), savings forfeiture, statuses | No (ledger only) |
| 4 | `savings-forfeiture` | Same forfeiture rule for matured plans' unpaid periods | No |
| 5 | `recovery-cases` | Opens cases on day +15, advances notices; **never executes** | No |
| 6 | `savings-accrual` | Month-end and maturity interest accruals per lot | No (ledger only) |
| 7 | `maturity` | Plans → `MATURED`, member told | No |
| 8 | `savings-expiry` | Cancels `PENDING` plans with no first deposit after 14 days | No |
| 9 | `loan-offer-expiry` | Expires unaccepted loan offers, releases guarantee reservations | No |
| 10 | `payout-eligibility` | E-ajo payouts → `ELIGIBLE` (or back), completes finished participations | No |
| 11 | `review-sla` | Flags receipts waiting > 48 h, reminds reviewers | No |
| 12 | `unidentified-deposit-ageing` | Flags deposits unmatched > 7 days, tells reconciliation staff | No |
| 13 | `bank-name-policy-compliance` | Tells members whose primary bank account fails `bankNamePolicy` (no staff override) to update it, once per account and policy (UF-09) | No |
| 14 | `scheduled-campaigns` | Enqueues per-recipient notifications for scheduled custom/bulk campaigns whose time has arrived (also runs hourly before `notification-dispatch`) | No |
| 15 | `penalty-notices` | One digest per member of penalties charged since the last run | No |
| 16 | `due-reminders` | Reminders before/on due dates, before savings maturity, guarantor requests waiting | No |
| 17 | `notification-dispatch` | Sends the emails queued above (also runs hourly on its own) | No |

The guide lists "penalties … first, then wallet auto-apply". Wallet auto-apply runs **before** the
penalty evaluation here (P3-06 hand-over): money already in the wallet settles due amounts before a
penalty is accrued for that day. The value-date engine would reverse such a penalty anyway, so the
result is the same; this order only avoids accrue-then-reverse entries (OQ-37, owner-confirmed).

`runEAjoPenaltyJob` (P3-05) is **not** registered: since P3-06 the `penalties` job accrues e-ajo
penalties through `recalculateLateness()`; running both engines would be redundant.

## Catch-up, idempotency, batches and leases

- **Catch-up by date.** Jobs derive their work from the database and dates, never from "today only":
  penalties accrue every missing day up to today, interest recognition covers every due instalment not
  yet recognised, savings accrual back-fills missed month ends, recovery opens cases for every
  obligation past day +15. Reminders and penalty notices handle the days since their last successful
  run (`(since, today]`, at most 14 days back) and skip what is no longer relevant (paid, receipt in
  review, past the grace days).
- **Idempotency keys.** Penalty accruals are unique per (instalment or e-ajo period, date), so a re-run
  finds the accrual and posts nothing; interest `loan-interest-due:{instalmentId}` (+ `interestRecognisedAt`);
  savings accrual unique per (lot, date); recovery one case per obligation; wallet auto-apply
  `auto-wallet:{memberId}:{date}`; notices `due-reminders:{memberId}:{date}`,
  `penalty-notices:{memberId}:{date}` (one row per recipient and channel).
- **Runs and cursors.** `JobRun` holds one row per job and run key (Lagos day; UTC minute for the hourly
  dispatch): status, cursor, counts, invocations, attempts and a short error summary (no personal
  data). A call processes batches of 25 items until its time budget is spent and stores the cursor;
  the next call resumes there with the same date. A run left unfinished when a new day starts is
  marked `FAILED` ("superseded"): the new day's catch-up covers it.
- **Leases.** `JobLease` (one row per job, expires after budget + 60 s). A second trigger that finds a
  job leased stops and reports it as `busy`; it never processes the same job at the same time.
- **Failures.** An error is recorded on the run and retried by the next call, up to 3 attempts; then
  the run is `FAILED` for the day, the workflow fails (GitHub emails the repository owner) and later
  jobs still run. The next day's run catches up.

## Monitoring (owner)

- **Admin → Settings → Scheduled jobs** (`/admin/settings/jobs`, owner only): last success, last run,
  processed/failed counts and the error of each job; emails that could not be delivered (bounced or out
  of retries, last 7 days) and emails waiting more than an hour.
- The owner's **dashboard** shows an alert when a job has not succeeded for `jobStaleAlertHours`
  (36 hours), a job failed, or emails could not be delivered.
- GitHub Actions → "Scheduled jobs" has the log of every call.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `dueReminderLeadDays` | 3 | Reminders go out this many days before a due date / maturity, and guarantor requests are re-sent after this many days |
| `jobStaleAlertHours` | 36 | Owner alert when a job has not succeeded for this long |
| `paymentReviewSlaHours` | 48 | Review SLA (job `review-sla`) |
| `unidentifiedDepositAlertDays` | 7 | Deposit ageing (job `unidentified-deposit-ageing`) |

Settings changes are audited (`SocietySetting`). Penalty rates are not settings; they change only
through versioned rate changes.

## When something goes wrong

| Symptom | Check |
|---|---|
| Dashboard says jobs have not completed | GitHub Actions tab: is the workflow enabled, are the runs green? Secrets set? |
| Workflow fails with HTTP 401/403 | `CRON_SECRET` differs between GitHub and Vercel |
| HTTP 503 | `CRON_SECRET` missing or shorter than 32 characters in Vercel |
| A job is `FAILED` with an error | Fix the cause, then Actions → Run workflow with `job` = that job (and `force` if it already finished today) |
| Emails stuck "waiting more than an hour" | Hourly run disabled, or Resend down (see `resend-domain-setup.md`) |
| A run always reports `busy` | A previous call crashed while holding the lease; it expires by itself after ~2 minutes |
