# Scheduled jobs — operating runbook (P5-05)

Setup, the endpoint, the job list and their order are in `scheduler.md` (P4-04). This page is what
the owner does day to day and when something goes wrong.

## Daily check (1 minute)

The owner's dashboard shows an amber **scheduled jobs** notice when anything is wrong, and the
**System health** notice (`/admin/settings/health`) for the other monitored areas. No notice = the
daily run finished. Once a week, open Settings → **Scheduled jobs** and check every job's "Last
success" is within the last day.

## Detecting a stopped scheduler

Signs, from earliest to latest:

1. GitHub emails the repository owner when a "Scheduled jobs" workflow run fails.
2. Settings → Scheduled jobs shows a job **Overdue** (no success for `jobStaleAlertHours` = 36 hours)
   or **Failed**; the dashboard and System health show the same.
3. Members report reminders or penalties that did not appear.

Causes, in order of likelihood:

| Cause | How to tell | Fix |
|---|---|---|
| Workflow disabled (GitHub pauses scheduled workflows of a public repository after 60 days without commits; or someone disabled it) | Actions → "Scheduled jobs" shows "This scheduled workflow is disabled" | Enable workflow |
| Secret mismatch | Workflow log: HTTP 401/403 | Set `CRON_SECRET` to the same value in Vercel (redeploy) and GitHub |
| `CRON_SECRET` missing/short in Vercel | HTTP 503 | Set it (≥ 32 chars), redeploy |
| Wrong address | Workflow log: DNS/404 | Fix `SCHEDULER_APP_URL` (production URL, no trailing `/`) |
| App down / deploy failing | HTTP 5xx on every call; Vercel shows errors | Fix the deploy first (`incident-response.md`) |
| Out of Actions minutes | Actions billing page | Add minutes or a payment method |

## Manual catch-up (safe)

Every job catches up by itself from the database and dates, and is idempotent (`scheduler.md` →
"Catch-up, idempotency"). After fixing the cause, run it now instead of waiting for 00:17:

1. GitHub → Actions → **Scheduled jobs** → **Run workflow** → set `daily` → Run.
2. Watch the log: it calls the endpoint until `hasMore` is `false` (up to 40 calls).
3. Settings → Scheduled jobs: every job **OK**.

To re-run one job that already succeeded today: Run workflow with `job` = its name and
`force` = true. Re-running is safe; it changes nothing that is already done.

What catch-up covers after an outage of N days: penalties for every missed day, interest
recognition for every due instalment, savings month-end accruals, maturity, offer and plan expiry,
recovery cases (day +15). **Reminders and penalty digests only look back 14 days**: after a longer
outage some reminders are not sent (they are no longer useful); penalties are still charged.

Never call the endpoint with a past `asOf` or a `memberIds` list in production — the endpoint does
not accept them, by design.

## A job failed halfway

- Each job works in batches of 25 and stores a **cursor** after each batch. The work on each item
  is idempotent (unique keys per accrual, entry and notice), so a batch that was interrupted and is
  run again posts nothing twice.
- The next call resumes from the cursor (same Lagos date). After **3 failed attempts** the run is
  `FAILED` for that day; later jobs in the daily set still run.
- A run left unfinished when the next day starts is marked `FAILED` ("superseded"); the new day's
  catch-up covers its work.

What to do:

1. Settings → Scheduled jobs → the job's **Problem** column shows a short error (no personal data).
2. If it names a data problem (e.g. a refused posting, `UNBALANCED_JOURNAL`), check System health
   and the activity log, then report it to the developer with the job name, run key and error.
   Do not change data by hand.
3. Once fixed (or if it was a transient outage), run the job again (`job` = name, `force` = true).
4. Check the dashboard for the products it touches (overdue counts, recovery cases).

A job that keeps failing does not block money in or out: receipts, confirmations, payouts and
reversals work without the scheduler. What goes stale is penalties, interest, statuses,
reminders and recovery case progression.

## Email dispatch

The hourly run sends queued emails and retries failed ones (5 attempts, back-off 5/10/20/40 min).
"Emails waiting more than an hour" means the hourly run is not running, or Resend is down
(`resend-domain-setup.md`, status page). Emails that bounced or ran out of retries are counted on
Settings → Scheduled jobs; the in-app copy is still on the member's notifications page.

## Who may do what

- Viewing job health and System health: the OWNER only.
- Running the workflow: anyone with write access to the GitHub repository — keep that list short.
