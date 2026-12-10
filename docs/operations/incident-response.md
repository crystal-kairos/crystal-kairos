# Incident response (P5-05)

What to do when something goes wrong. The OWNER leads every incident; the developer is called
for anything that needs code or database access. **Rules: contain first, never edit financial
data by hand, write everything down.**

## 0. Where problems show up (monitoring)

| Signal | Where | Raised by |
|---|---|---|
| Job failed / not run for 36 h | Dashboard notice, Settings → Scheduled jobs, GitHub email | P4-04 |
| Emails undeliverable / waiting > 1 h | Dashboard notice, Settings → Scheduled jobs | P4-04 |
| Unbalanced ledger posting refused | Dashboard notice, **Settings → System health** | `OPS.UNBALANCED_JOURNAL_BLOCKED` |
| Cloudinary upload/download failures | System health | `OPS.STORAGE_ERROR` |
| Member with 3+ rejected receipts in 7 days | System health | receipt decisions |
| Unusual sign-in activity (24 h): ≥ 20 failed sign-ins, ≥ 10 from one address, ≥ 3 lockouts, ≥ 10 failed MFA codes, ≥ 5 failed step-ups | System health (critical for one-address, lockouts, step-ups) | auth audit events |
| Production settings missing/invalid | System health (production only), `pnpm env:check` | env inventory |
| Receipts waiting > 48 h, deposits unmatched > 7 days, capacity alerts, correction tasks | Dashboard / queues | P3-07, P3-10, P3-09 |
| App errors, slow pages | Vercel → Logs / Observability | hosting |

Alerts carry **counts and job names only** — never member names, emails, amounts, account numbers
or IP addresses. Details are in the Activity log (`/admin/activity`, permission-checked) and the
Vercel logs. There is no external error-monitoring service (owner decision 2026-12-09); adding one
(e.g. Sentry) is a separate PR that must document data redaction.

Check System health every working day (it is on the owner's dashboard when anything is flagged).

## 1. First steps for any incident

1. **Severity.**
   - *Critical*: money may be lost or sent wrongly, data exposed, an account taken over, the ledger
     refused a posting, the app or database down.
   - *High*: payments cannot be confirmed or paid out, scheduler down > 1 day, email down.
   - *Normal*: one feature broken, a single member affected.
2. **Contain** (critical): pause payouts (tell staff), disable the "Scheduled jobs" workflow if jobs
   are involved, revoke sessions / deactivate the affected account (sections 4–6).
3. **Record** in an incident note (private document): time noticed, who, what was seen, every
   action taken with time. No passwords or full account numbers in it.
4. **Preserve evidence**: do not delete records, files or logs. Export the relevant Activity-log
   page; note Vercel log times.
5. **Fix** through the app's normal flows (reversal, value-date correction, reconciliation). Code
   or database changes only through a reviewed PR / the owner's documented procedure.
6. **Close**: write what happened, the cause, what was changed, and what prevents it next time.
   Personal-data incidents: see section 9.

## 2. Suspected unauthorised transaction

A payout, confirmation or reversal nobody can explain, or a bank debit with no record in the app.

1. **Contain**: tell all staff to stop paying out. If a staff account may be misused, do section 6
   now.
2. **Find it**: Activity log → filter by the date; search the payment/disbursement number or the
   bank reference. Every money action records the actor, time, reason, evidence and (for dual
   control) both staff members. Check the evidence file on the record.
3. **Compare with the bank**: is the money really gone (statement debit), or only recorded?
4. If the **record is wrong but no money moved**: reverse it (`runbooks.md` §2) with the reason.
5. If **money left the bank wrongly**: call the bank at once (recall/hold the transfer, report fraud);
   then record the outcome in the app (payout reversal when the money comes back). The member's
   balances stay correct in the app; the loss is an accounting matter for the owner and accountant.
6. A bank debit with **no record in the app**: this is outside the app (someone with bank access).
   Follow the bank's fraud process; record any related charges through Reconciliation.
7. Review who has which permission (Settings → Permissions) and dual-control flags
   (`SINGLE_OPERATOR` in the Activity log).

## 3. Repeated payment rejection

System health shows a member with 3+ rejected receipts in a week.

1. Open the member's receipts (Payments queue → search) and read the rejection reasons.
2. Honest mistakes (wrong amount, unreadable photo, wrong account): contact the member and explain;
   check the society bank account shown to members is correct.
3. Suspicious pattern (edited receipts, re-used references, other people's transfers): do not
   confirm anything further for that member; keep all files (they are evidence); the OWNER decides
   on deactivation (section 6) and any report.

## 4. MFA reset for a locked-out staff member

A staff member lost their authenticator **and** their backup codes.

1. Verify identity out of band (in person, or a call to the number on file) — never on the strength
   of an email or chat message alone.
2. The OWNER opens **Settings → Staff → Security** (`/admin/settings/staff/<id>`) and chooses
   **Reset two-step verification**, writes the reason (how the identity was checked) and confirms
   with their own code (step-up). This removes the authenticator and backup codes, ends every
   session, forgets trusted devices and emails the staff member. It is recorded as
   `AUTH.MFA_RESET` with the reason. (A member's MFA is reset the same way from the member's page,
   section "Account security", by the OWNER or staff with `MEMBERS_APPROVE`.)
3. The staff member signs in with their password and enrols a new authenticator (MFA is mandatory
   for staff); they save the new backup codes.
4. If the **OWNER** is locked out: there is no second owner by design. Keep the owner's backup codes
   in a sealed, safe place (and the password manager). Losing both needs the developer and a
   database change under a written procedure; treat it as a critical incident.

## 5. Account locked by failed sign-ins

After repeated wrong passwords an account locks for 15 minutes, doubling on each further lockout up
to 24 hours; the holder gets an email; trusted devices are revoked.

1. If the holder did it: they wait, or the OWNER (staff: Settings → Staff → Security) /
   `MEMBERS_APPROVE` staff (members: the member's page → Account security) choose **Unlock account**
   with a reason and step-up (audited `AUTH.ACCOUNT_UNLOCKED`; the holder gets an email).
2. If the holder did **not** do it (System health "lockouts" or "failed sign-ins from one address"):
   treat as an attack on that account. Contact the holder, have them change the password (reset
   link from the login page) and check their sessions (Security page). Several accounts at once:
   the attack is wider — tell all staff, check Vercel logs for the source, consider Vercel's
   firewall rules for that address.

## 6. Compromised account

Signs: sign-ins the holder did not make (Security page → sessions/trusted devices), actions in the
Activity log they did not do, password-reset or MFA emails they did not request.

**Member account**
1. Ask the member to reset their password (login page) and revoke all sessions and trusted devices
   from their Security page.
2. Check what changed in the Activity log for that member: bank-account or next-of-kin change
   requests (they need staff approval — reject any the member did not make), wallet withdrawal
   requests (reject them in Wallet withdrawals), loan/guarantor decisions.
3. If needed, staff deactivate the member (member's page → Account security → **Deactivate
   account**, reason and step-up; `MEMBERS_APPROVE` or the OWNER). The OWNER can also **Sign out
   everywhere** there, which ends every session and forgets trusted devices
   (`AUTH.SIGNED_OUT_BY_OWNER`) and tells the member by email and in-app. A member who died or left gets a settlement case instead.

**Staff account** (critical)
1. The OWNER removes the staff member's permissions immediately (Settings → Permissions): this
   stops every admin action at the next request, even with a live session.
2. On Settings → Staff → Security the OWNER chooses **Sign out everywhere** (or **Deactivate
   account** if the person must not come back), resets their MFA (section 4) and has them reset
   their password. Each needs a reason and step-up and is in the Activity log.
3. Review every action by that account since the earliest suspicious time (Activity log, actor
   filter): confirmations, payouts, reversals, permission changes, profile-change approvals.
   Reverse what was wrong (`runbooks.md` §2).
4. Rotate any secret that person could have seen (`environment.md` → Rotating a secret).

**Owner account** (critical): change the password, revoke all sessions (Security page — note it
also signs out the current session), re-enrol MFA, rotate `AUTH_SECRET` (signs everyone out), and
review the Activity log for permission grants and staff created.

## 7. Platform problems

| Problem | Do |
|---|---|
| App down / errors after a release | Vercel → Deployments → promote the previous deployment; then investigate. Migrations are not rolled back (`deployment.md`). |
| Deploy fails with a migration error | Stop. `CLAUDE.md` → "Database migrations" rule 7. The previous deployment stays live. |
| Database unavailable | Prisma Console status; wait or contact Prisma support. Data loss/corruption → `backup-restore.md` → "Real restore". |
| Unbalanced posting refused (System health) | Nothing was posted. Note the time, report to the developer with the source type from the Activity log entry (`OPS.UNBALANCED_JOURNAL_BLOCKED`). Do not retry the action repeatedly. |
| Cloudinary failures | Check Cloudinary status and credentials (`pnpm env:check`). Members can retry uploads later; nothing is posted without a stored receipt. |
| Email down | Resend status; queued emails are retried hourly for 5 attempts (`scheduled-jobs.md`). In-app copies are unaffected. |
| Scheduler down | `scheduled-jobs.md` |

## 8. Leaked secret

A secret was pasted into chat/email, committed, or a laptop with the password manager was lost.
Rotate it immediately (`environment.md` → Rotating a secret), then check the provider's logs for
use. A leaked `DATABASE_URL` is critical: rotate the password, review the database for changes
(`pnpm invariants:check`, Activity log), restore if needed.

## 9. Personal-data incidents

Exposure of member data (wrong person saw a receipt, export sent to the wrong address, leaked dump):
contain it (revoke access, ask for deletion), record who/what/when, and inform the owner the same
day. The cooperative decides with counsel whether the members and the data-protection authority
(NDPC under the Nigeria Data Protection Act 2023) must be notified and by when — see
`data-protection.md`. Do not delay containment while that is decided.
