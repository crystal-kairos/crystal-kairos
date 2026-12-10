# Data protection baseline (P5-05, D-21)

The technical baseline the app provides, and the procedures around it, for the cooperative's
compliance review. **The legal obligations (Nigeria Data Protection Act 2023, NDPC guidance, the
cooperative's bye-laws) are for the client and counsel to confirm (D-21)**; nothing here is legal
advice. Items marked **Decision** need the owner/counsel before launch (they are on the launch
gate in `release-checklist.md`).

## 1. What personal data the app holds

| Data | Who | Where |
|---|---|---|
| Name, email, phone, date of birth, address, membership number(s) | members | database |
| Bank accounts (number, bank, resolved account name) | members, next of kin, settlement payees | database (full numbers; masked in lists) |
| Next of kin (name, relationship, phone, bank account) | members' relatives | database |
| Passport photo, payment receipts, consent PDFs, payout evidence, settlement documents (death certificates, letters of administration) | members, guarantors, families | Cloudinary, private (`authenticated` delivery) |
| Financial records: savings, loans, guarantees, e-ajo, wallet, payments, journal | members | database |
| Security data: password hash, encrypted TOTP secret, backup codes (hashed), sessions, trusted devices, hashed IP addresses | all users | database |
| Audit log (who did what, when) | all users | database |
| Email delivery records | recipients | database + Resend |

## 2. Baseline controls (status)

| Control | Status | Where |
|---|---|---|
| Privacy-notice acceptance recorded at registration (version + time) | Built — but the notice text does not exist yet and the version is hard-coded `v1.0` | `PrivacyConsent`, `models/auth/query.ts`. **Decision:** counsel supplies the notice; it gets a public page; the version recorded must match the published text (security-review F-04). Imported members (P5-04) have no consent row: they must accept on first sign-in or the import notice must cover it. |
| Privacy policy and terms pages | **Missing** — launch blocker (owner, 2026-12-09) | landing-page footer must link them |
| Private file storage | Built: every upload is `authenticated` in Cloudinary under `CLOUDINARY_BASE_FOLDER`; files are served only through `/api/files/[id]` and `/api/guarantees/[id]/evidence` after an ownership/permission check, with `no-store` | `lib/storage/*` |
| Access logging for sensitive views | Built: staff views of a member's **bank details** and **next of kin** (`SECURITY.STAFF_MEMBER_BANK_VIEWED` / `_NOK_VIEWED`), any **member file or consent evidence** (`SECURITY.STAFF_MEMBER_FILE_VIEWED`, P5-05), **settlement documents** (`SETTLEMENT.DOCUMENT_VIEWED`) and **exports** (`MEMBERS.EXPORTED`, `RECONCILIATION.EXPORTED`) | Activity log, filter "Read" |
| Least privilege | Built: 32 permissions, granted per staff member by the OWNER; staff are never members (D-15) | Settings → Permissions |
| Masking | Account numbers masked in lists; full numbers only where needed (e.g. `LOANS_DISBURSE` to make the transfer) | `maskAccountNumber` |
| Strong authentication | Built: MFA mandatory for staff, lockout, revocable sessions, step-up for sensitive actions | P1-07, UF-04 |
| No secrets/personal data in logs and alerts | Audit metadata redacts passwords/tokens and masks account numbers; health alerts carry counts only | `sanitizeAuditMetadata`, `lib/domain/system-health.ts` (finding F-03: lockout audit rows still store the email) |
| Deactivation instead of deletion | Built (server); financial history and audit stay intact | Member page / staff Security page → Account security (reason + step-up, audited) |
| Encryption in transit / at rest | HTTPS (Vercel, HSTS header since P5-05); Prisma Postgres and Cloudinary encrypt at rest (provider); TOTP secrets encrypted with `MFA_ENCRYPTION_KEY` | |
| Backups | Encrypted provider backups + PITR; manual dumps stored encrypted | `backup-restore.md` |

## 3. Processors (for the compliance review)

| Processor | Role | Personal data it receives | Location / notes |
|---|---|---|---|
| Vercel Inc. | App hosting, logs | everything in transit; request logs (IP, URL, user agent) | US-based; region of the functions set in the Vercel project. Log retention per plan. |
| Prisma Data, Inc. (Prisma Postgres) | Database | all stored data | Region chosen when the database is created (pick the closest available to Nigeria); backups per plan |
| Cloudinary Ltd. | File storage | receipts, photos, consent PDFs, evidence, settlement documents | Private delivery only |
| Resend (Plus Five Five, Inc.) | Email delivery | recipient email, name, email body (notification text, links) | Delivery events stored by Resend |
| Paystack | Bank-account name resolution | bank code + account number looked up; returns the account name | Nigerian processor (Stripe group) |
| GitHub (Microsoft) | Code hosting, CI, scheduler | no member data (CI uses dummy data; the scheduler sends only the secret; never run invariants/reconcile against production in Actions) | |

**Decision:** the client confirms each processor's data-processing terms and any cross-border
transfer basis, and lists them in the privacy notice.

## 4. Retention

The app keeps everything by default; nothing is deleted automatically.

| Records | Proposed retention | Notes |
|---|---|---|
| Financial records (journal, payments, receipts, loans, savings, e-ajo, settlements) and their evidence | at least as long as accounting/tax/cooperative law requires (commonly 6+ years after the member's exit) | **Decision** (accountant/counsel). The ledger is append-only by design. |
| Audit log | same as financial records | needed to explain every financial change |
| Member profile of a deactivated member | as long as their financial records | name and number are needed to make sense of the records |
| Rejected receipts | same as financial records | evidence of a refused claim |
| Sessions, trusted devices, rate-limit counters | short (expire by themselves) | |
| Email delivery rows | 2 years proposed | **Decision** |
| Manual database dumps | last 3 releases | `backup-restore.md` |
| Vercel/Resend/Cloudinary provider logs | provider default | check plan settings |

There is no automatic purge job yet. When the retention periods are decided, a later PR can add one
(scheduled job, `lib/jobs/`), never touching records still inside their period.

## 5. Data-subject requests (access, correction, deletion)

1. **Receive** the request (email or in person) and record it (date, member, what is asked) in the
   cooperative's request log — not in the app.
2. **Verify identity** out of band (call the phone on file, or in person). Never act on an email
   alone.
3. **Access**: staff with `MEMBERS_READ` compile the member's profile, statement and documents from
   the app; export only what is asked; send it securely (not as a plain email attachment to a new
   address). Each view is access-logged.
4. **Correction**: the member uses the profile-change flow (sensitive fields go through staff
   approval, P3-02B); staff may correct on their behalf where the app allows it.
5. **Deletion**: financial records and their evidence cannot be erased while the retention period
   runs (section 4); explain that to the member. What can be done: deactivate the account (the
   member can no longer sign in; history stays), remove optional data on request (e.g. passport
   photo — needs a developer action today), stop non-essential messages. Anything else needs counsel.
6. **Respond** within the time counsel sets (the NDPA sets deadlines for responses), and record the
   outcome in the request log.

## 6. Breach handling

See `incident-response.md` §9: contain first, record, tell the owner the same day; the owner and
counsel decide on notifying the NDPC and the affected members within the statutory deadline.
