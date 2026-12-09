# UI and functionality fix plan ("fix waves" FW1–FW4)

Owner review of 2026-12-08 (`ui review` PDF), plus a mobile audit of the member and admin screens
(Pixel 5 viewport, 393 px, e2e seed data). This happens **before guide wave 9 (P5-05)**.

Owner answers to the planning questions (2026-12-08) are built into the steps below and listed under
"Owner decisions". Each fix wave has at most four steps, so two can run in Claude Code sessions and two in
Google Antigravity at the same time.

The fix waves are named **FW1 … FW4** so they are never confused with the guide waves 1–9. The steps
are **UF-01 … UF-15**.

## Rules for fix waves (all sessions: Claude Code and Google Antigravity)

- **Each step has its own branch, created from the latest `origin/dev`.** The branch name is the one in
  the table (`fix/uf-NN-…`). One step per branch.
- **A fix wave starts only when every step of the previous fix wave is merged into `dev`.** Steps in the
  same fix wave do not edit the same files, so they can run in parallel. Each step lists the files it
  **owns**. If a step needs to change a file owned by another step in the same wave, keep the change
  minimal and say so in the PR.
- **All rules in `CLAUDE.md` still apply.** That includes guards on every action, `AppError`, audit
  events, migrations being frozen once pushed, no edits to `dev`, and a PR only when the owner asks.
- **Definition of done for every step:**
  - `pnpm typecheck`, `pnpm lint` (no new errors in touched files), `pnpm test` and `pnpm exec next build`
    all pass.
  - The screens you touched are checked at **393 px** (phone) and **1366 px** (laptop). Attach before and
    after screenshots to the PR.
  - Any e2e spec whose selectors you changed is updated (`e2e/`).
- **Shared files:**
  - Locale and sidebar keys: add your own keys only.
  - `lib/services/society-settings.service.ts`: append your own keys under a comment naming your step.
  - `lib/services/audit.service.ts`: append your own action codes only.
- **CLAUDE.md:** a step updates only its own row in the status table at the end of this file.
  Hand-over notes go under "Notes for later steps".
- **Owner commands:**
  - `Start fix wave FWn`
  - `Start fix wave FWn, step UF-NN`
  - `Continue fix wave FWn`
  - `Rebase fix wave FWn`

  They work like the guide-wave commands in `CLAUDE.md`.

## Overview

| Fix wave | Step | Branch | Owner gate |
|---|---|---|---|
| FW1 | UF-01 App shell, sidebar and navigation | `fix/uf-01-app-shell-navigation` | — |
| FW1 | UF-02 Registration form | `fix/uf-02-registration-form` | — |
| FW1 | UF-03 Activity log filters and classification | `fix/uf-03-activity-log` | — |
| FW1 | UF-04 Security: backup codes, trusted devices (skip 2FA for 7 days) | `fix/uf-04-security-trusted-devices` | — |
| FW2 | UF-05 Society settings tab and enrol-on-behalf switches | `fix/uf-05-society-settings-enrolment` | — |
| FW2 | UF-06 Admin dashboard: real data only | `fix/uf-06-admin-dashboard` | — |
| FW2 | UF-07 Members list and old membership numbers | `fix/uf-07-members-list` | — |
| FW2 | UF-08 Savings product cards (admin and member) | `fix/uf-08-savings-product-cards` | — |
| FW3 | UF-09 Bank name-match policy | `fix/uf-09-bank-name-policy` | — |
| FW3 | UF-10 Member detail mini-dashboard (admin) | `fix/uf-10-member-detail-overview` | — |
| FW3 | UF-11 Member mobile polish: dashboard, hubs, wallet | `fix/uf-11-member-mobile-hubs` | — |
| FW3 | UF-12 Member mobile polish: profile, banks, forms | `fix/uf-12-member-mobile-forms` | — |
| FW4 | UF-13 Next-of-kin account resolution | `fix/uf-13-next-of-kin-resolution` | — |
| FW4 | UF-14 Admin mobile pass (tables and queues) | `fix/uf-14-admin-mobile` | — |
| FW4 | UF-15 Copy and dummy-content sweep, final mobile check | `fix/uf-15-copy-sweep` | — |

Why the steps are grouped this way:

- **FW1** is the shell (sidebar, bottom bar, header, layouts), which every later visual step sits on, plus
  three independent pieces: registration, the activity log, and security / trusted devices.
- **FW2** needs the shell. UF-05 also creates the society-settings tab that UF-09 extends in FW3.
- **FW3:** UF-09 needs UF-02's public account-resolution path and UF-05's settings tab. UF-11 and UF-12
  need UF-01's bottom bar and header. UF-10 needs UF-05's enrol switches, because it rearranges the same
  page. UF-10, UF-11 and UF-12 use UF-07's old membership number and its `MembershipNumber` component.
  Only UF-10 edits the society-settings field registry in FW3, apart from UF-09's two appended entries.
- **FW4:** UF-13 changes the same account-resolution code as UF-09. UF-14 builds on UF-06 and UF-07.
  UF-15 is the final sweep.

---

## FW1

### UF-01 App shell, sidebar and navigation

**Files it owns:**
- `components/layout/Sidebar.tsx`, `MobileBottomBar.tsx`, `AddPopUp.tsx`, `Header.tsx`
- `app/admin/layout.tsx`, `app/dashboard/[users]/layout.tsx`
- `components/common/Logo.tsx`
- `app/(public)/page.tsx`, `components/home/LandingPage.tsx`, the public header, mobile nav and footer
- `app/error.tsx`, `app/not-found.tsx`, `components/auth/UnauthorizedActions.tsx`
- not `proxy.ts`: UF-01 needs no redirect, and UF-04 owns the MFA part of it

**Sidebar scrolling (PDF "Sidebar").**
- The cause: the layouts are `div.flex.h-screen`, and the right-hand column has its own `overflow-auto`.
  The sidebar (16 admin items) has no height cap, so the page and the inner column both scroll, which
  gives two scrollbars on the right.
- The fix:
  - Make the sidebar `sticky top-0 h-dvh`, with a nav list that scrolls on its own
    (`overflow-y-auto min-h-0`). Logo at the top, and Add / Settings / Logout pinned at the bottom.
  - Let the **document** scroll the main content: remove the inner `overflow-auto` and `h-screen`.
- The document-scroll change also fixes mobile. Today the address bar never collapses, because the page
  scrolls inside a div.
- Check that the `fullPage` screenshots and `useRefreshWhenVisible` still behave.

**Admin "Add" button (PDF).**
- Keep **New Member** (`/admin/members/new`). Remove **New Saving** (it goes to the product form) and
  **New Eajo Record** (it goes to the group form) for now.
- With one item left, the Add button becomes a plain "Add member" link. No dropdown is needed.
- Fix the menu item as well: `DropdownMenuItem` wraps a `<Link>` without `asChild`, so clicks on the
  padding do nothing.
- **Check the New Member page** (owner asked; UF-07 owns the page itself): it has name, email and
  confirm email. `createMemberAction` writes **no audit event**, so UF-07 adds one.

**Mobile bottom bar.**
- Admin: today it renders all 16 nav items as 16 grid columns, so the labels overlap and nothing is
  readable. Show Dashboard, Payments (verification), Members and Payouts, plus **More** (owner decision). More opens a sheet with the rest of the permitted sections,
  Settings and Logout.
- Member: today 6 items are squeezed in. "My Savings" wraps onto two lines, "Dashboard" touches the edge,
  and Notifications and Profile can only be reached from the avatar. Use 4 items (Home, Savings, Loans,
  E-ajo) plus **More** (Wallet, Guarantees, Notifications, Profile, Bank accounts, Security, Logout).
  Labels on one line. Add `pb-[env(safe-area-inset-bottom)]`.
- Remove the floating green "+" on admin mobile, which covers content. "Add member" lives in More.

**Header on mobile.**
- Show the logo (or the page title) on the left. Today the bar is empty apart from icons on the right
  (`w-[90%]`, right-aligned).

**Navigation to `/` (PDF "Navigation"; owner decision 2026-12-08).**
- Typing `/` in the address bar **keeps the landing page**. Signed-in users are not redirected away
  from it.
- Inside the signed-in app (admin and member layouts), every "home" link goes to the user's own
  dashboard (`homePathFor(role)`). This covers the logo in the sidebar and header, "Return home" on
  `app/error.tsx` / `app/not-found.tsx`, and `UnauthorizedActions.tsx`.
  - Give `Logo` an `href` prop and pass the home path from the layouts.
  - The error, not-found and unauthorized pages read the session: dashboard if signed in, `/` otherwise.
- **Landing page with a valid session:** replace the Login / Register buttons (header, mobile nav, hero
  and footer calls to action) with **Go to dashboard**, linking to `homePathFor(role)`.
  - Read the session on the server in `app/(public)/page.tsx` and the public header.
  - A session that is waiting for the MFA challenge counts as not signed in, so the buttons stay
    Login / Register.

### UF-02 Registration form

**Files it owns:**
- `components/auth/RegistrationForm.tsx` and `components/auth/registration-steps/*`
- `store/register.store.ts`, `schema/auth.schema.ts`, `register` in `models/auth/query.ts`
- a new public resolve action/route

1. **Account number says "Please sign in" (PDF).**
   - The cause: `BankingDetails.tsx` calls `resolveAccountNameAction`, which requires a session.
   - Add a **public resolve path for registration only**:
     - no session
     - rate-limited per IP and per email (reuse the existing rate limiter if there is one; otherwise a
       small table or in-memory limiter, documented)
     - returns only the account name
     - the bank code must come from the bank list
   - `register` must **resolve the account again on the server** and store that name. Never trust
     `accountName` from the browser; today it does.
   - Leave the name-match rule as it is today (UF-09 replaces it).
2. **Selects clear when going Back (PDF).**
   - Save the current step's values to the store **before** changing step, on both Back and Next.
   - Stop the `reset()` effect overwriting a mounted Radix `Select`.
   - Check every select and combobox: gender, next-of-kin relationship, both bank comboboxes, and the
     interests step.
   - Add a test.
3. **Date of birth (PDF).**
   - The calendar's latest selectable day is today minus 18 years; later days are disabled.
   - Schema rule: age ≥ 18. Also a sensible earliest date (for example, 100 years ago).
   - Empty by default: today the store defaults it to *today*.
   - Apply the same rule wherever date of birth is edited (profile and profile-change forms).
4. **Mobile findings:**
   - Gender is pre-selected as "Male": make it empty with a placeholder.
   - The step labels under the stepper are 10 px and wrap to three lines: shorten them or show only the
     current step's label on mobile.
   - Add the logo / a link back to the home page above the form.

### UF-03 Activity log filters and classification

**Files it owns:**
- `components/admin/ActivityLogClient.tsx`, `app/admin/activity/page.tsx`
- `queryAuditEvents` in `lib/services/audit.service.ts` (filter parameters only)
- a new `lib/domain/audit-classification.ts`

- **Read-only vs changes data.**
  - Add `classifyAuditAction(action): 'READ' | 'MUTATION' | 'AUTH'`.
  - READ: `SETTLEMENT.DOCUMENT_VIEWED`, `RECONCILIATION.EXPORTED`, `SECURITY.STAFF_MEMBER_*_VIEWED`, …
  - AUTH: sign-in, MFA challenge, sign-out.
  - MUTATION: everything else (the default, so new codes are safe).
  - Add a filter select (All / Changes data / Read-only / Sign-in & security) that maps to
    `action: { in | notIn }` on the server. Unit-test the classifier.
- **Instant search:** debounce 300 ms, put the value in the URL, remove the Search button, keep Reset.
- **Category filter:** the hidden `categoryFilter` state has no UI. Either expose it or remove it.
- **For UF-06:** export the classifier so the dashboard can show "recent actions that changed data".

### UF-04 Security: backup codes, trusted devices (skip 2FA for 7 days)

**Files it owns:**
- `app/(account)/security/page.tsx` (plus small components if it is split)
- the MFA challenge page (`/login/mfa`) and `verifyMfaChallengeAction`
- the sign-in path where the MFA challenge is decided (`auth.ts` / `proxy.ts`): the MFA check only
- a new `TrustedDevice` model and migration
- a new `lib/services/trusted-device.service.ts`

**Backup codes (PDF "Admin MFA page").**
- After MFA is enabled, add **Copy all** (clipboard, with a "Copied" toast) and **Download .txt**. The
  file is `crystal-kairos-backup-codes-YYYY-MM-DD.txt` and holds the codes plus a one-line warning.
  - The codes are never stored in local storage or the URL.
  - Keep "I have saved these codes".
- `app/(account)` has no layout, so the page has no header, sidebar or bottom bar. On a phone a member has
  no way back. Add a back link to the user's home (`homePathFor`), and check the page at 393 px.

**Trusted devices (owner request 2026-12-08).** Today staff enter a 2FA code at every sign-in. Add a
"don't ask on this device for 7 days" option.
- On the MFA challenge page, add a checkbox: **Don't ask for a code on this device for 7 days**. It is
  unticked by default, and a short note tells the user not to tick it on a shared computer.
- When the code is correct and the box is ticked:
  - Create a `TrustedDevice` row: `id`, `userId`, `tokenHash` (SHA-256 of a random 32-byte token),
    `label` (browser and OS from the user agent), `createdAt`, `expiresAt`, `lastUsedAt`, `revokedAt`,
    `revokedReason`.
  - Set an `httpOnly`, `Secure`, `SameSite=Lax` cookie holding the raw token. The cookie expires at
    `expiresAt`.
- **At the next sign-in:** if the cookie's token matches an active, unexpired row **for the same user**,
  the session is marked as having passed the MFA challenge, exactly as `verifyMfaChallengeAction` does
  today.
  - Record `lastUsedAt` and an audit event `AUTH.MFA_SKIPPED_TRUSTED_DEVICE`.
  - The password is still required.
  - A cookie for another user is ignored.
- **Step-up is never skipped.** Sensitive actions (reversals, withdrawals, permission changes…) still ask
  for a code.
- **Every trusted device of a user is revoked** when any of these happen: password change or reset, MFA
  reset or disable, new backup codes, "sign out all sessions", or the account being deactivated or locked.
  Revoked rows are kept for the audit trail.
- **Security page:** a "Trusted devices" list (label, added, last used, expires) with **Revoke** per
  device and **Revoke all**.
- **Owner admin view:** the owner's MFA-reset screen also revokes the staff member's devices.
- **Setting:** `mfaTrustedDeviceDays`, default **7**, where `0` turns the feature off.
  - Add the key to `society-settings.service.ts` only. UF-05 builds the settings tab in FW2, and UF-09
    adds this field to it in FW3.
- **Applies to** everyone with MFA enabled: staff, and members who turned MFA on.
- **Audit codes:** `AUTH.TRUSTED_DEVICE_ADDED`, `AUTH.TRUSTED_DEVICE_REVOKED`,
  `AUTH.MFA_SKIPPED_TRUSTED_DEVICE`.
- **Tests:**
  - A trusted device skips the challenge.
  - An expired or revoked device, or another user's cookie, does not.
  - Step-up still asks for a code.
  - Every revocation trigger above works.
- Follow the migration rules in `CLAUDE.md`, and update `schema-design.md` in this PR.

---

## FW2 (starts when FW1 is merged)

### UF-05 Society settings tab and enrol-on-behalf switches

**Files it owns:**
- `components/admin/AdminSettingsClient.tsx` (new "Society" tab)
- new `models/admin/society-settings-actions.ts`
- `components/admin/members/EnrolOnBehalf.tsx`
- the enrol-on-behalf server actions (`createSavingsForMemberAction`, `addMemberToEAjoGroupAction`):
  the gate only

- **Society settings tab.**
  - Only the OWNER can change these settings: `requireOwner` plus step-up.
  - Every change is audited with the old and new value.
  - The tab uses `setSocietySetting` (there is no UI for it today). Start with the keys this plan
    needs; other existing keys can be added to the tab later.
  - It is built as a reusable list of typed fields, so UF-09 adds its own field without touching the
    rest.
- **New keys:**
  - `allowStaffEnrolSavings: false` (default)
  - `allowStaffEnrolEAjo: false` (default)
- The settings fields are listed in one registry file (`lib/domain/society-settings-fields.ts`). Later
  steps add their field there with one append-only entry each.
- **When a switch is off:**
  - The buttons on the member page are hidden.
  - The server action refuses: `STAFF_ENROLMENT_DISABLED`. The server must check this even if the button
    is hidden.
- Record the change against OQ-23 in `docs/decisions/open-questions.md`. OQ-23 allowed enrolment; this
  makes it an owner switch that is off by default.
- When the buttons are shown, add space below them (PDF). Today they touch the Personal Info card.

### UF-06 Admin dashboard: real data only

**Files it owns:**
- `components/admin/AdminDashboardClient.tsx`, `app/admin/page.tsx`
- `getAdminDashboardStats` in `models/admin/query.ts`

1. **Recent admin actions.**
   - Read the same `AuditEvent` source as `/admin/activity` (the latest 5–8 staff events that changed
     data, via UF-03's classifier).
   - Make each row a link to the activity page, filtered to that event or its correlation id.
   - The two views then match.
   - Today the target cells look clickable but are not links.
2. **Verification queue card.**
   - *Payment receipts* = the count of `SUBMITTED` submissions, linking to `/admin/verification`.
   - *KYC documents* becomes **Pending applications**: the count of `PENDING` memberships, linking to
     `/admin/members?status=pending`.
   - *Profile changes*: keep. Fix the red "Review" text on the blue card, which cannot be read.
   - **Start queue processing**: keep it pointing at `/admin/verification`.
   - Remove the "identity documents" wording.
3. **System health card: remove it** (owner decision 2026-12-08, for a simpler dashboard).
   - Today it is hard-coded ("Operational", 100% bars, "Last checked: Just now").
   - The scheduled-jobs alert banner already exists and stays.
   - **No dummy values anywhere on the dashboard.**
4. **Stat cards on mobile:** a 2 × 2 compact grid instead of four tall cards.

### UF-07 Members list and old membership numbers

**Files it owns:**
- `components/admin/MembersData.tsx`, `MembersFilterUI.tsx`, `components/tables/membersColumns.tsx`
- the members query
- `app/admin/members/new/*`, `createMemberAction`
- a migration adding the old membership number
- a new shared `components/members/MembershipNumber.tsx`

- **Download (PDF).**
  - CSV export of exactly what the table shows: the same filters, search and sort, all pages (not only
    the current page), or only the selected rows when rows are selected.
  - Put it behind a permission (the members-view permission plus an audited `MEMBERS.EXPORTED` event).
    The code does not exist yet: add `MEMBERS_EXPORTED: 'MEMBERS.EXPORTED'` to `AuditAction` **and** to
    `READ_AUDIT_ACTIONS` in `lib/domain/audit-classification.ts` (otherwise exports count as "Changes data";
    `tests/unit/audit-classification.test.ts` fails on a `…EXPORTED` code missing from that list).
  - Mask account numbers the way list views do; include no bank details unless the owner asks.
  - Open the CSV in Excel (UTF-8 BOM) and test it.
  - An `.xlsx` is optional; CSV is enough unless the owner wants Excel formatting.
- **Add member button** on the members page, linking to `/admin/members/new` (`MEMBERS_CREATE` only).
- **Default sort: newest first** (`createdAt desc`). The user can still change it.
- **New member page:**
  - Add an audit event to `createMemberAction` (it has none).
  - Show a clear success state ("Set-password email sent to …") with "Add another".
  - Make sure a duplicate email gives a field error.

**Old membership number (owner decision 2026-12-08).** Members created by staff get a **new** membership
number as today. Staff can also record the member's number from the society's old records, so activity
from before the app can be traced.
- **Schema:**
  - Add `Membership.legacyMembershipNumber`: nullable, trimmed, unique where set (a partial unique index).
    Write the migration SQL so it can be re-run.
  - Update `schema-design.md`.
- **New member form:** an optional "Old membership number" field. A duplicate gives a field error.
- **Members list:** search also matches the old number. The old number is a column in the export.
- **Changing the old number later** (adding, correcting or removing it) is done on the member detail
  page, which UF-10 owns. Each change is audited with the old and new value.
- **Display, through the shared `MembershipNumber` component** (props: `number`, `legacyNumber`,
  `showLegacy`):
  - The new number is shown normally.
  - The old one is shown next to it, struck through, with "(old)".
  - **Copy always copies the new number**, and so does the payment narration.
  - A member with no old number sees only the new one.
- **Owner setting `showLegacyMembershipNumber`** (default `true`):
  - When the owner turns it off, members no longer see the old number anywhere.
  - Staff still see it on the member detail page and can still search by it.
  - The value is kept in the database.
  - UF-07 adds the key only. UF-10 adds the field to the settings tab, and UF-11 / UF-12 use the
    component on member screens.
- **Member import (P5-04):** if the import file has an old-number column, map it to this field. Mention
  this in `docs/operations/member-import.md`.

### UF-08 Savings product cards (admin and member)

**Files it owns:**
- `components/admin/AdminSavingsClient.tsx` (product tab)
- `components/savings/SavingsHubClient.tsx` (available products section)
- a new shared `components/savings/RateSummary.tsx`
- a pure helper in `lib/domain/rate-policy.ts`

- **Rate summary** from `termRates`, not the long `rates` string:
  - "1–12 months · 1.00%–12.00%"
  - If only a few terms exist, the list itself: "3, 6, 12 months · 3%–12%"
- **Admin cards:** the full table is shown in a "View rates" disclosure or popover, and in the edit form.
- **Member cards:** a compact "See all rates" sheet, so the member can see the rate for each term before
  choosing.
- **Admin "…" menu (PDF "looks awful").**
  - Use the shared `DropdownMenu` with proper item padding, icons, `asChild` links and a right-aligned
    menu.
  - **Deactivate asks for confirmation** first, with a note that existing plans are not affected.
- "Select all terms" already exists on the product form (`SavingsProductForm.tsx`). The owner
  confirmed (2026-12-08) that nothing more is needed.

---

## FW3 (starts when FW2 is merged)

### UF-09 Bank name-match policy

**Files it owns:**
- `lib/banking/provider.ts` (`checkNameSimilarity` → policy-aware matcher)
- a new `lib/domain/bank-name-policy.ts`
- bank parts of `models/members/actions.ts` and `profile-change-actions.ts`
- `getProfileCompletion` in `lib/services/profile.service.ts`
- `app/dashboard/[users]/banks/*`
- the UF-02 public resolve path (matching only)
- a new field in UF-05's settings tab

- **Setting:** `bankNamePolicy: 'STRICT' | 'PARTIAL' | 'RELAXED'`, **default `PARTIAL`**. Pure function
  `matchesNamePolicy(memberName, resolvedName, policy)`:
  - **Normalising names:** case-insensitive; punctuation and extra spaces removed.
  - **Titles are ignored** (owner decision 2026-12-08). Keep the list of titles in one constant, for
    example: Mr, Mrs, Miss, Ms, Dr, Prof, Engr, Chief, Alhaji, Alhaja, Hajia, Pastor, Rev, Barr, Oba,
    Otunba.
  - **Initials do not count** as a matching name ("T" or "T."; owner decision 2026-12-08).
  - **STRICT:** the same set of name tokens in any order. "Tunde James Rabiu" matches "Rabiu Tunde James";
    "Rabiu Tunde" is rejected.
  - **PARTIAL:** at least **two** tokens in common, in any order. This works both ways: a 2-name member
    against a 3-name account, and a 3-name member against a 2-name account. One token in common is
    rejected, and so is a member who has only one name.
  - **RELAXED:** any name is accepted. The resolved name is still stored and shown to staff.
  - Unit-test every example in the owner's PDF.
- **Where the rule applies:**
  - adding a bank account
  - registration (the UF-02 path)
  - bank-detail profile changes
  - **setting an account as primary.** An account that fails the current rule cannot be made primary
    (`BANK_NAME_POLICY_MISMATCH`, with a clear message).
  - **Staff override** (owner decision 2026-12-08): staff may accept a mismatched account only with a
    written reason of at least 10 characters.
    - Step-up is required.
    - The audit event `BANK.NAME_POLICY_OVERRIDDEN` records the policy, the member, the actor and the
      reason. It holds no full account number.
    - The account is marked as overridden so the policy check accepts it. This is the one column this
      step may add, for example `BankAccount.nameCheckOverrideAt` / `nameCheckOverrideBy`.
- **Tightening the policy:**
  - **Not stored:** compliance is computed when it is read. `getProfileCompletion` treats the primary
    account as missing when it fails the current rule. Every product and payout gate then blocks, exactly
    like "no bank account", without a migration and without stale flags.
  - **Notify** affected members once: a new catalogue event `BANK_POLICY_CHANGED`, or an
    `ADMIN_BROADCAST` to the affected list. In-app and email: "Update your bank account or make a
    matching account primary".
  - **Already approved payouts** are still paid to the account they were approved with (owner decision
    2026-12-08). `WalletWithdrawal` already stores a snapshot of that account. **Requested but not yet
    approved** withdrawals are checked against the new rule when they are approved.
  - **No grace period** (owner decision 2026-12-08): the block applies as soon as the policy changes.
- **Settings tab:** add the `bankNamePolicy` field and UF-04's `mfaTrustedDeviceDays` field to the field
  registry.
- **Disputes:** each withdrawal already stores which account it used. Add the policy in force and the
  match result to the request's audit metadata (no full account number).
- **Banks page on mobile:** the double card nesting wastes width on phones; flatten it while changing
  this page.
- Docs:
  - Record the owner decisions in `docs/decisions/open-questions.md`.
  - Update `schema-design.md` for the override columns.

### UF-10 Member detail mini-dashboard (admin)

**Files it owns:**
- `app/admin/members/[memberId]/page.tsx`
- new `components/admin/members/MemberOverview*.tsx`
- a staff query `getMemberOverviewForStaff` in `models/members/query.ts`

- Above the personal, next-of-kin and bank info, show tabs or cards. **Each one appears only if the
  viewer has the matching permission**:
  - **Wallet:** available, held, balance; latest money activity.
  - **Savings:** plans with status, balance, next due date.
  - **Loans:** active or overdue loans, outstanding (write-off aware), next instalment.
  - **E-ajo:** participations, slot, payout status.
  - **Guarantees:** loans and e-ajo the member guarantees, amount reserved, usage records.
  - **Open items:** receipts in review, recovery cases, withdrawal requests, profile changes.
- Reuse the existing member queries: `getUserLedgerBalances`, `getMemberWalletPage`,
  `getMemberSavingsPlans`, `getLoanRecords`, `getMemberEAjoParticipations`,
  `getMyLoanGuaranteeRequests`, `getGuaranteeUsageRecordsQuery`.
  - They already accept staff through `requireMemberOrStaffWithPermission`.
  - Run them in parallel and keep each list short (5 items) with "View all" links to the admin pages
    filtered to the member.
- Each card links to its admin detail page.
- **Old membership number** (from UF-07):
  - Show it with the `MembershipNumber` component.
  - Staff with `MEMBERS_EDIT` (or the closest existing permission) can add, correct or remove it, with an
    audit event.
  - Add the `showLegacyMembershipNumber` field to the settings tab.
- Viewing is read-only. No new audit event is needed, unless bank or next-of-kin details are viewed, which
  is already audited.

### UF-11 Member mobile polish: dashboard, hubs, wallet

**Files it owns:**
- `app/dashboard/[users]/page.tsx` and the bento components
- the `SavingsHubClient` hub section (not the product cards, which belong to UF-08 and are merged by then)
- the loans hub, e-ajo hub, wallet and guarantees page clients

Findings from the 393 px audit:

- **Dashboard:**
  - The "Cooperative receiving account" card sits above "Welcome back". Put the greeting first and make
    the account card compact (it can be collapsed).
  - The wallet card's **Save** / **Update Details** buttons are unclear: rename them to what they do, or
    remove them.
  - **Recent activity** table: the amount's "+" wraps onto its own line and the titles wrap over three
    lines. Use a list layout on mobile (title and date on the left, amount and status on the right).
- **Savings, Loans and Wallet hubs:** each stat is a full-width card about 170 px tall, so a phone shows
  1–2 numbers per screen. Use a compact 2-column grid (the total stays wide).
- **Page tops are inconsistent:** some pages have "Back to Dashboard" and about 60 px of space above;
  Wallet and E-ajo have none. Use one page-header component (title, description, optional action). Drop
  the "Back to Dashboard" links where the bottom bar already gives navigation.
- Show the membership number with UF-07's `MembershipNumber` component (dashboard and receiving-account
  card). Copying the narration uses the new number.
- **Optimistic and error states** from P4-06 must keep working. Check the receipt upload dialog fits a
  phone: the file picker, the date input and the buttons stay visible above the keyboard.

### UF-12 Member mobile polish: profile, banks, forms

**Files it owns:**
- `app/dashboard/[users]/profile/*` (not `banks/*`, which UF-09 owns in this wave)
- savings subscribe form, loan application form, e-ajo slot selection
- a new shared date formatter

- **Dates:** the profile shows the date of birth as `5/15/1992` (US format). Add a `formatDate()` (Lagos,
  `15 May 1992`) and use it on all member screens.
- **Profile:**
  - Show the membership number with the `MembershipNumber` component (the old number struck through while
    `showLegacyMembershipNumber` is on).
  - Hide the "USER" role badge, which is meaningless to members.
  - Hide empty "Registered Interests" or show "None".
  - The page is long: reorder it as summary, passport photo, personal, next of kin, bank, change
    requests.
- **`/savings/new` without a product** shows a dead-end "Missing Product Context" screen. Redirect to the
  product list, or show a button back to it, in plain language.
- **Loan application:**
  - The guarantor email placeholder is cut off.
  - The 12 term chips take half a screen: use a select, or a 3-column grid, on mobile.
- **Forms in general:** inputs at least 16 px font (stops iOS zoom), sticky submit area, and no content
  hidden under the bottom bar.

---

## FW4 (starts when FW3 is merged)

### UF-13 Next-of-kin account resolution

**Files it owns:**
- `components/auth/registration-steps/NextOfKin.tsx`
- the next-of-kin edit and profile-change forms
- `register` (next-of-kin part)
- the next-of-kin branch of the profile-change actions

- Resolve the next-of-kin account the same way as the member's: bank plus 10-digit number gives the
  account name, filled in and read-only. The server resolves it again; the browser value is never
  trusted.
- **No name-match rule:** the account must belong to the next of kin, not the member. Optionally warn
  when the resolved name shares no token with the next-of-kin name; ask the owner whether to block or
  only warn.
- Today `register` stores `accountName: 'Not Specified'` when it is missing. Make the field required
  once resolution exists, and handle legacy rows with that value when displaying them.

### UF-14 Admin mobile pass (tables and queues)

**Files it owns:** the admin page clients not owned above (verification, disbursements, loans,
savings list, e-ajo, withdrawals, reversals, reconciliation, settlements, notifications).

- Wide tables scroll inside their card but give no hint and cut off the last column (for example,
  Status on the dashboard table). Either:
  - add a visible horizontal-scroll affordance and keep the key columns (who, amount, status) first, or
  - show stacked rows below `md`.
- Search fields: the placeholders are cut off ("Member name, email, membership no., receipt…"). Shorten
  them.
- Queue filter chips and tabs: one scrollable row, not wrapping onto three lines.
- Dialogs: full-height sheets on phones, with the action buttons always visible.

### UF-15 Copy and dummy-content sweep, final mobile check

**Files it owns:** text-only edits anywhere. Avoid layout changes; those belong to the steps above,
which are merged by now.

- Remove marketing or placeholder claims that are not true:
  - "Secure Cooperative Trust: all savings deposits are secured by physical asset backing…" (savings hub)
  - "Receipts and identity documents requiring manual review to maintain ledger integrity"
  - any other dummy status, percentage or "Just now".
  - Search: `grep -rn "Operational\|Just now\|physical asset" components app`.
- Consistent wording: "e-ajo" vs "Eajo" vs "Ajo", "plan" vs "package", sentence case on buttons.
- Run one final pass of every member screen at 393 px and 360 px, plus the admin dashboard, and add the
  screenshots to the PR.
- Re-run `pnpm test:e2e`.

---

## Owner decisions (2026-12-08)

- **`/` and home links (UF-01):** typing `/` keeps the landing page. "Home" links inside the signed-in app
  go to the user's dashboard. With a valid session, the landing page shows "Go to dashboard" instead of
  Login / Register.
- **System health (UF-06):** removed.
- **Old membership number (UF-07, UF-10, UF-11, UF-12):** members get a new number. Staff may record the
  old number for tracing. Members see the old number struck through until the owner hides it; it stays in
  the database. Copy always copies the new number.
- **Select all terms (UF-08):** already exists on the product form; nothing to do.
- **Bank names (UF-09):** titles are ignored. Staff may override a mismatch with a reason. Already
  approved payouts go to the account they were approved with. No grace period.
- **Fix wave size:** up to four steps per wave (two in Claude Code sessions, two in Antigravity).
- **Trusted devices (UF-04):** new request. An option on a device to skip 2FA at sign-in for 7 days.
- **Admin phone bottom bar (UF-01, UF-14):** Dashboard, Payments (verification), Members, Payouts, plus More.
- **Initials (UF-09):** an initial ("T.") does not count as a matching name.

## Notes for later steps

- **From UF-01 (app shell, sidebar and navigation):**
  - Authenticated layouts (`app/admin/layout.tsx`, `app/dashboard/[users]/layout.tsx`) now use document scrolling (`min-h-dvh`, no inner `overflow-auto`) with `Sidebar` pinned (`sticky top-0 h-dvh`, scrollable `<nav className='flex-1 min-h-0 overflow-y-auto'>`). Main content has bottom clearance `pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-6` for the fixed mobile bottom bar.
  - `getValidSessionUser()` / `resolveValidSessionUser()` in `lib/authz/session-home.ts` validates the live `UserSession` read-only and returns `null` while MFA is pending; reuse it anywhere a public/account/error screen needs to know whether a session is fully signed in (e.g. UF-04 back link or public screens).
  - `Logo` now supports `size='compact'` and `textClassName` (default `text-on-primary` for dark sidebar; pass `text-primary dark:text-foreground` on light surfaces) in addition to `href`.
  - Mobile bottom bar uses 4 primary items + `More` Radix Dialog sheet (Admin: Dashboard, Payments, Members, Payouts + More with Add member / remaining permitted sections / Settings / Security / Logout; Member: Home, Savings, Loans, E-ajo + More with Wallet / Guarantees / Notifications / Profile / Bank accounts / Security / Logout). UF-11/UF-12/UF-14 can rely on this bottom bar and mobile header logo.

- **From UF-02 (registration form):**
  - **UF-09:** the registration path is `resolveRegistrationAccount` (`lib/services/registration-bank.service.ts`), used by
    the public lookup `resolveRegistrationAccountNameAction` (`models/auth/registration-bank.ts`) and by `register`
    (`models/auth/query.ts`). No name-match rule is applied there yet: add `matchesNamePolicy` in `register` (against the
    registrant's name) and, if the form should warn early, return the match result from the public action. The public
    action must keep returning no other account data.
  - **UF-13:** the next-of-kin bank on the registration form now uses `BankSelectCombobox` and stores the bank **name**
    only (no code); `register` still stores `'Not Specified'` for a missing next-of-kin account. Reuse
    `findListedBank` / the rate limiter (`consumeRateLimit`, `lib/services/rate-limit.service.ts`) for a public
    next-of-kin lookup.
  - Rate limiter: `consumeRateLimit(rule, identifier)` with table `rate_limit_counters` (hashed keys). Client IP for
    limits: `getRequestClientIp()` (`lib/authz/client-ip.ts`). Reuse both for any other public endpoint.
  - Date-of-birth rules (18 to 100, Lagos calendar, `YYYY-MM-DD`) are in `lib/domain/date-of-birth.ts`; reuse them if a
    date-of-birth field is ever added to the profile or profile-change forms (none exists today, OQ-39).
  - Registration wizard: each step has its own form instance (`RegistrationForm` keys it by step); values are saved to
    the store on Back, Next, Skip (clears the step) and "complete later" (`registration-steps/step-values.ts`). The
    store's `step2` now has `bankCode`; `resetRegistration` clears the store after a successful registration.

**From UF-04 (security, trusted devices):**
- Setting `mfaTrustedDeviceDays` (default 7, `0` = off, capped at 30 by `normaliseTrustedDeviceDays`) is only in
  `society-settings.service.ts`. **UF-09** adds it to the society-settings field registry (FW3), as planned.
- Any new flow that changes a password, resets/disables MFA, replaces backup codes, deactivates or locks an account must
  call `revokeAllTrustedDevices(tx, { userId, reason })` (`lib/services/trusted-device.service.ts`). Already wired:
  `consumePasswordSetupTokenAndSetPassword`, `resetUserMfa`, `enrollMfa`, `revokeAllUserSessions`, `recordLoginAttempt`
  (lockout), `deactivateUserAction`, settlement case opening.
- There is no MFA-reset screen yet: `resetMfaAction` (OWNER for staff) already revokes the target's devices; whoever builds
  the screen gets that for free.
- New audit codes `AUTH.TRUSTED_DEVICE_ADDED`, `AUTH.TRUSTED_DEVICE_REVOKED`, `AUTH.MFA_SKIPPED_TRUSTED_DEVICE`; **UF-03**'s
  classifier should count them as "Sign-in & security".
- Sign-in sessions now carry a browser label (`UserSession.userAgentLabel`, e.g. "Chrome on Windows").
- "Revoke All" sessions on `/security` now says it signs out this session too and signs the user out (it always revoked the
  current session; the old text said "all other sessions").
- `/security` links home with `prefetch={false}`: a prefetched `/admin` before MFA enrolment caches the proxy's redirect back
  to `/security` and breaks the post-enrolment navigation. Keep that if the page moves into a layout (UF-01's shell).

- **UF-03 → UF-06 / UF-04 / UF-07:** `lib/domain/audit-classification.ts` exports
  `classifyAuditAction(action)` (`'READ' | 'MUTATION' | 'AUTH'`), `READ_AUDIT_ACTIONS`,
  `AUTH_AUDIT_ACTIONS`, `NON_MUTATION_AUDIT_ACTIONS`, and `getAuditActionFilterForClass('MUTATION')`
  (`{ notIn: [...] }` for Prisma). `queryAuditEvents` accepts `classification` and searches by event
  `id` as well as `correlationId`. `/admin/activity` reads `?q=&type=&outcome=&from=&to=&page=` from
  the URL, so UF-06 dashboard rows can link directly to `/admin/activity?q=<correlationId or eventId>`.
  The lists hold only real `AuditAction` codes; a unit test fails if one is unknown, if an `AUTH.*` code
  is missing from the AUTH list or a `…VIEWED` / `…EXPORTED` / `…DOWNLOADED` code from the READ list.
  UF-07 must add `MEMBERS.EXPORTED` to both `AuditAction` and `READ_AUDIT_ACTIONS`.
  **"Changes data" = MUTATION action with an outcome other than FAILURE / DENIED / BLOCKED** (refused
  attempts such as `SECURITY.AD_HOC_CREATION_BLOCKED` changed nothing; the log labels them "Attempted
  change (not applied)"). UF-06's "recent actions that changed data" must use
  `getChangesDataWhere()` (action **and** outcome filter) or `isDataChangingAuditEvent(action, outcome)`,
  not the action filter alone.

- **From UF-05 (society settings tab & enrol-on-behalf switches):**
  - **UF-09 / UF-10:** append new settings to `SOCIETY_SETTINGS_FIELDS` in `lib/domain/society-settings-fields.ts`
    (pure, client-safe). Supported field types are `'boolean'`, `'number'` (`min`/`max`/`step`/`integer`/`unit`)
    and `'select'` (`options: [{ value, label, description? }]`), with sections `'enrolment'`, `'banking'`,
    `'security'`, `'membership'`, `'general'`. Both `components/admin/SocietySettingsTab.tsx` (in
    `AdminSettingsClient.tsx` -> **Society** tab) and `models/admin/society-settings-actions.ts`
    (`getSocietySettingsAction`, `updateSocietySettingAction`, `updateSocietySettingsAction` — OWNER + step-up,
    auditing old and new value via `setSocietySetting`) read the registry automatically.
  - `allowStaffEnrolSavings` and `allowStaffEnrolEAjo` default to `false` (OQ-23 updated). When off,
    `app/admin/members/[memberId]/page.tsx` hides the buttons in `EnrolOnBehalf` and
    `createSavingsForMemberAction` / `addMemberToEAjoGroupAction` refuse with `STAFF_ENROLMENT_DISABLED`
    (after `requirePermission` and D-15 `assertTargetUserIsMember`).
  - Tests that mutate `allowStaffEnrolSavings` / `allowStaffEnrolEAjo` take
    `acquireSuiteLock('society-settings-enrolment')`.

- **From UF-06 (admin dashboard):**
  - Many services call `recordAuditEvent` without `actorRole` (e.g. `PAYMENT.CONFIRMED`, `FINANCIAL.POSTING`,
    `SAVINGS.PLAN_ACTIVATED`), so "staff events" are filtered on the actor's account role
    (`actor: { role: { in: [OWNER, ADMIN] } }`), not on `AuditEvent.actorRole`. Do the same in any other
    staff-activity view.
  - Link helpers in `lib/domain/admin-dashboard.ts` (`buildActivityEventHref`, `shortEntityId`,
    `formatDashboardEventTime` in Lagos time). **UF-14** can reuse the dashboard's list-of-links rows (no table)
    for other admin lists on phones.
  - The dashboard used colour classes that are not in the theme (`text-warning-amber`, `bg-light-red`,
    `text-success-green`, `text-on-primary-container`, …), so they rendered uncoloured. UF-06 switched its
    own file to the theme tokens (`warning`, `error`, `success`, `on-primary`, `*-container`); **UF-15**
    should sweep the rest of the app for the same dead classes.
  - `getLastMonthMembersCount` (`models/members/query.ts`, UF-07's file) is no longer used by the dashboard;
    UF-07 may remove it.

- **From UF-07 (members list and old membership numbers):**
  - `Membership.legacyMembershipNumber` (nullable, trimmed, case-insensitive partial unique index `memberships_legacyMembershipNumber_unique`, migration `20261208170200_uf_07_legacy_membership_number`). Pure helpers: `normaliseLegacyMembershipNumber` and `validateLegacyMembershipNumber` in `lib/domain/membership-number.ts` (client-safe, max 64 chars, no control chars).
  - Shared display component: `MembershipNumber` in `components/members/MembershipNumber.tsx` (`number`, `legacyNumber`, `showLegacy`, `fallback`, `copyable`). Copy always copies `number` only, never `legacyNumber`. **UF-10** uses it on `/admin/members/[memberId]` with `showLegacy={true}` and adds the edit control; **UF-11** and **UF-12** use it on member screens passing `showLegacy={await getSocietySetting('showLegacyMembershipNumber')}`.
  - Setting `showLegacyMembershipNumber` (default `true`) is added to `lib/services/society-settings.service.ts` only; **UF-10** adds it to the society-settings field registry.
  - New audit codes: `MEMBER.CREATED` (`AuditAction.MEMBER_CREATED`, classified `MUTATION`) and `MEMBERS.EXPORTED` (`AuditAction.MEMBERS_EXPORTED`, in `READ_AUDIT_ACTIONS`).
  - CSV export route `GET/POST /api/admin/members/export` shares `buildMembersWhere` / `memberOrderBy` (`lib/services/members-query.service.ts`) with `getAllMembers`, requires `MEMBERS_READ`, outputs UTF-8 BOM + CRLF CSV (no bank details, includes `Old Membership Number`), and exports either selected `ids` or all matching pages.
  - Member import (`P5-04`) now maps optional `legacy_membership_number` to `Membership.legacyMembershipNumber` with in-file and DB case-insensitive duplicate checks (`docs/operations/member-import.md`).

- **From UF-08 (savings product cards):**
  - Product cards no longer show the stored `SavingsProduct.rates` string; they use `summariseSavingsTermRates(termRates)`
    (`lib/domain/rate-policy.ts`): 3+ consecutive terms → "1–12 months", up to 4 other terms → "3, 6, 12 months", more →
    "5 terms, 1–12 months"; rates as "1%–12%" (at most two decimals, trailing zeros dropped by `formatRatePercent`).
    The helper uses `Prisma.Decimal`, so **call it on the server** (both savings pages do) and pass the plain
    `SavingsRateSummary` to the client; `components/savings/RateSummary.tsx` only imports its type.
  - `app/admin/savings/page.tsx` now maps products to plain values before passing them to `AdminSavingsClient`
    (the client props no longer have `rates`, `createdAt`, `createdByUser`).
  - **UF-11:** the hub's product grid is `md:grid-cols-2 lg:grid-cols-3`; the "See all rates" sheet is a `Dialog` styled as
    a bottom sheet below `sm`. The e2e selector "Configure Plan" is unchanged.
  - The shared `DropdownMenuItem` has no padding of its own; UF-08 passes `px-3 py-2` per item rather than changing
    `components/ui/dropdown-menu.tsx` (also used by `MembersFilterUI`, UF-07). UF-14/UF-15 may move it into the component.
  - **UF-15:** the dead `success-green` classes (see UF-06's note) are already replaced by the theme's `success` in
    `AdminSavingsClient.tsx`, `SavingsHubClient.tsx` and `RateSummary.tsx`.

- **From UF-09 (bank name-match policy):**
  - Pure rules live in `lib/domain/bank-name-policy.ts` (`matchesNamePolicy`, `evaluateBankAccountNamePolicy`,
    `normalizeNameTokens`, `IGNORED_NAME_TITLES`, `isBankNamePolicyTighter`, `validateNameOverrideReason`);
    `lib/banking/provider.ts` (`checkNameSimilarity`) delegates to it with default `'PARTIAL'`.
  - Setting `bankNamePolicy` (`'STRICT' | 'PARTIAL' | 'RELAXED'`, default `'PARTIAL'`) and UF-04's
    `mfaTrustedDeviceDays` (0–30 days, default `7`) are registered in `SOCIETY_SETTINGS_FIELDS`
    (`lib/domain/society-settings-fields.ts`). Tightening `bankNamePolicy` in `updateSocietySettingsAction`
    immediately notifies affected active members once (IN_APP + EMAIL, `NotificationEventType.BANK_POLICY_CHANGED`,
    dedupe key `bank-policy-changed:<policy>`).
  - Migration `20261209114000_uf_09_bank_name_policy` adds `BankAccount.nameCheckOverrideAt` / `nameCheckOverrideBy` /
    `nameCheckOverrideReason` and `NotificationEventType.BANK_POLICY_CHANGED`. New audit code:
    `AuditAction.BANK_NAME_POLICY_OVERRIDDEN` (`BANK.NAME_POLICY_OVERRIDDEN`, MUTATION, no full account number).
  - `getProfileCompletion` computes primary bank compliance live (returns `bankNamePolicy` and
    `primaryBankNameMismatch`); a non-compliant primary account makes the Bank Account section incomplete so all
    product and payout gates block immediately with no grace period. Already-approved payouts (wallet, savings, e-ajo)
    still pay to their snapshotted approved account; requested-but-unapproved withdrawals are re-checked on approval.
  - **Staff override on the member page (review follow-up):** `/admin/members/[memberId]` marks each bank account that
    fails the live policy (computed on the server) and, for staff with `BANK_NAME_OVERRIDE_PERMISSIONS`
    (`PROFILE_CHANGES_REVIEW` / `MEMBERS_APPROVE`, in `lib/domain/bank-name-policy.ts`) or the OWNER, offers
    "Accept this account" (`BankNameOverrideDialog`: reason ≥ 10 characters, step-up,
    `overrideBankAccountNamePolicyAction`). Overridden accounts are labelled.
  - **Accounts accepted before UF-09 (review follow-up):** older accounts (looser matching, registration accounts that were
    never name-checked, staff-added accounts without an override column) fail `PARTIAL` and are blocked as soon as UF-09 is
    deployed. The daily job `bank-name-policy-compliance` (`lib/jobs/bank-name-policy-compliance.job.ts`) tells each such
    member once (`BANK_POLICY_CHANGED`, in-app + email). Tightening and the job share the finder
    (`findMembersFailingBankNamePolicy`) and the dedupe key `bank-name-policy:<policy>:<bankAccountId>`
    (`lib/services/bank-policy-notifications.ts`), so a member is told once per account and policy level. Notices are
    enqueued with `enqueueNotificationsSafely`: a notification problem never rolls back the owner's setting change.
  - **UF-13:** `resolveRegistrationAccountNameAction` accepts optional `memberName` to return a `nameMatch` preview;
    leave `memberName` omitted for next-of-kin resolution (next-of-kin has no member-name-match rule).
  - Tests mutating `bankNamePolicy` take `acquireSuiteLock('society-settings-bank-name-policy')`.
- **From UF-10 (member detail mini-dashboard):**
  - Cards and their permissions are in `lib/domain/member-overview.ts` (`resolveMemberOverviewAccess`). `MEMBERS_READ`
    alone opens the member page but no money card; each card follows its product permissions (wallet: transaction read/
    review or wallet permissions, money activity only with transaction read; guarantees: loan and/or e-ajo read; open
    items: one row per permission). Lists are capped at 5 (`MEMBER_OVERVIEW_LIST_LIMIT`) with links to the admin pages:
    loans and receipts filter by `?q=<membership number>`, savings by `?q=<username>` (the savings list has no
    membership-number search).
  - The loader reads models directly with small selects (wallet via `getWalletSummary`, outstanding via
    `getLoanInstalmentOutstanding` / `getEAjoPeriodOutstanding`, so write-offs are subtracted) and reuses
    `getGuaranteeUsageRecordsQuery` for OQ-22 usage records. The product queries the plan listed
    (`getMemberSavingsPlans`, `getLoanRecords`, …) lack next-due dates, outstanding and payout status, and each
    re-checks the session, so they are not called. A section that fails shows an error inside its card only.
  - A guarantee row shows "up to" (consented, or requested while pending) **and** "reserved" (what is held now): a
    consented loan guarantee often holds ₦0 because the borrower's own savings cover the loan.
  - Old number: there is no `MEMBERS_EDIT` permission, so `MEMBERS_CREATE` (which already sets it on the new-member
    form) or the OWNER may edit it (`LEGACY_NUMBER_EDIT_PERMISSIONS`). Service `updateLegacyMembershipNumber`
    (`lib/services/membership-legacy-number.service.ts`) locks the member, reuses `validateLegacyMembershipNumber`,
    refuses a case-insensitive duplicate (also when the unique index catches a race), and writes no event when the
    value is unchanged. Audit `MEMBER.LEGACY_NUMBER_CHANGED` (`beforeState`/`afterState`, `metadata.change` =
    `ADDED` / `CORRECTED` / `REMOVED`), classified "Changes data".
  - `DetailsHeader` now renders `MembershipNumber` (`showLegacy`, copy copies the new number only).
  - The UF-05 unit test no longer pins the registry to one section (UF-09 appends fields too).
  - **UF-14:** the overview cards are already one column on phones (no tables); the member page's personal / next-of-kin /
    bank cards below them are unchanged.

- **From UF-12 (member profile and forms):**
  - Shared date formatter `lib/domain/format-date.ts` (client-safe): `formatDate(value)` → "15 May 1992" on the Lagos
    calendar (works for `@db.Date`, `YYYY-MM-DD` strings and timestamps; `—` or `fallback` when missing), `formatDateTime`
    ("9 Dec 2026, 14:05", 24-hour Lagos time), `formatMonthYear` ("May 2027"). No browser locale, no "Sept".
    Already used by the profile page, `ProfileChangeHistory`, the loan screens (`formatDay` in `loanDisplay.tsx` now calls it),
    `SavingsDetailsClient`, `NotificationList` and the e-ajo join form.
  - **UF-11:** switch its own files to it: `MemberWalletClient` (`fmtDate`), `SavingsHubClient` (maturity date),
    `MemberDashboardBento` (`toLocaleDateString(undefined, …)` = browser locale), `EAjoDashboardClient` and
    `UploadAjoReceiptDialog` (raw `p.dueDate`, `YYYY-MM-DD`). **UF-14/UF-15:** staff screens can use it too.
  - Sticky submit area for forms: `components/molecules/StickyFormActions.tsx` (sticks above the phone bottom bar, plain row
    from `md`; pass `-mx-N px-N` + a background when the form has its own padding). Used by the loan application, savings
    subscribe and e-ajo join forms. The shared `Input`/`Textarea` are already 16 px below `md`; native `<select>`s need
    `text-base md:text-sm` themselves.
  - `/dashboard/<id>/savings/new` without `productId` redirects to `/dashboard/<id>/savings`; an unknown or inactive product shows
    "This savings plan is not available" with a "See savings plans" button.
  - Profile page order: summary (name, email, `MembershipNumber` with `showLegacy` = setting for the member, always `true` for staff),
    passport photo, personal details (incl. referral and interests, "None" when empty), next of kin, bank accounts (masked, "Manage"
    link for the member), change requests. The "USER" role badge is gone.
  - **UF-15:** `bg-light-blue` is also a dead class (not in the theme); UF-12 replaced it with `bg-primary/10` in
    `NewSavingsClient` and `NewAjoClient` (and `success-green` → `success` there).

- **From UF-11 (member mobile polish: dashboard, hubs, wallet):**
  - Shared `MemberPageHeader` and `MEMBER_PAGE_CONTAINER_CLASS` in `components/members/MemberPageHeader.tsx`: reused across Dashboard, Savings, Loans, E-ajo, Wallet, and Guarantees (replaces ad-hoc page tops and drops redundant "Back to Dashboard" links). UF-12 (merged first) does not use them yet: the profile page and the savings/loan/e-ajo forms keep their own tops; **UF-15** can move them onto `MemberPageHeader` in the final sweep.
  - `SocietyAccountBanner` (`components/payments/SocietyAccountBanner.tsx`) is compact and collapsible (collapsed by default), sits beneath "Welcome back", displays `MembershipNumber` using the server-read `showLegacyMembershipNumber` setting, and always derives transfer narration from the canonical new `membershipNumber`.
  - Receipt upload dialogs (`UploadAjoReceiptDialog`, `SavingsDetailsClient`, `LoanDetailsClient`) and the wallet withdrawal dialog (`MemberWalletClient`) use `max-h-[90dvh]` flex dialogs with fixed headers/footers and scrollable form bodies so the file picker, date input, and submit buttons remain usable above a phone keyboard while preserving P4-06 optimistic updates and error rollbacks.
  - Replaced dead theme classes (`warning-amber`, `success-green`, `light-blue`) and low-contrast `text-on-error` on light surfaces in the touched member files (`MemberDashboardBento`, `LoansHubClient`, `EAjoDashboardClient`, `SavingsDetailsClient`).
  - Review (UF-11 merge with `dev`): dates on the dashboard (recent activity, "Today"), wallet history, savings hub maturity, e-ajo
    schedule and the e-ajo receipt dialog now use UF-12's `formatDate` / `formatMonthYear` (Lagos calendar, no browser locale).
    Staff viewing a member's dashboard always see the old membership number (`showLegacyMembershipNumber` applies to the member only).
  - **UF-15 (owner, 2026-12-09):** make the hub wrappers consistent. `app/dashboard/[users]/loans/page.tsx` wraps `LoansHubClient` in
    `MEMBER_PAGE_CONTAINER_CLASS`, while `SavingsHubClient` applies the container itself (and the e-ajo, wallet and guarantees pages wrap
    in the page). Pick one place (the page) for every member hub.
  - The dashboard's collapsed receiving-account card shows the cooperative's account number in full: confirmed by the owner (2026-12-09),
    it is the account members pay into.
- **From UF-15 (copy and dummy-content sweep):**
  - Removed untrue claims: landing page (invented member/savings stats, three made-up testimonials, "Trusted by 12,400+",
    floating "Payout received ₦500,000" card, "end-to-end encryption", "start your own private group", "Guaranteed",
    "Secured & Encrypted", dead Privacy / Terms / Security footer items), login side panel ("Join 2,500+ active members" with
    fake avatars), login "Regulated" badge ("Secure SSL" → "Secure connection"), savings hub "Secure Cooperative Trust …
    physical asset backing", e-ajo "guaranteed payout", policy preview "Just now" → "Preview". The copy now describes what the
    app does (offline transfer + receipt checked by staff, payouts to checked bank accounts, reversals instead of edits).
  - **Admin settings:** the "Notification preferences" tab was a mock (toggles saved nothing, then showed "saved successfully")
    and was removed; staff alerts are defined by the P4-02 catalogue. The staff list's status pill was hard-coded "Active": it
    now reads `User.isActive` (`getAdminStaffMembers` selects it) and shows "Deactivated" when false; roles read "Owner" / "Admin".
  - `app/dashboard/style-test` (a design test page with mock data, reachable in production) was deleted. The `style-test`
    branch in `features/realtime/refresh-policy.ts` and its unit test are now unused but harmless.
  - Wording: "e-ajo" everywhere (sidebar "Eajo" → "E-ajo", "Ajo" / "E-Ajo" / "eAjo" → e-ajo), "plan" not "package", sentence case on
    buttons, links and dialog titles (e.g. "Choose this plan", was "Configure Plan" — `e2e/savings-periods.spec.ts` updated;
    sessions "Revoke All" → "Revoke all sessions" so it never collides with the trusted-devices "Revoke all" the e2e clicks with
    `exact: true`). Headings and table headers keep their Title Case for now.
  - Every member hub now gets `MEMBER_PAGE_CONTAINER_CLASS` from its page (`savings/page.tsx` wraps `SavingsHubClient`).
  - Dead colour classes in app code replaced with theme tokens (`success-green`, `light-blue`, `light-green`, `warning-amber`,
    `surface-bright`, `surface-variant`, `*-fixed`, `primary-foreground`). **Still dead (owner decision):** the shadcn tokens
    `muted`, `card`, `border`, `accent`, `popover`, `destructive`, `*-foreground` (about 200 uses, mostly `components/ui/*` and
    hover states) have no `--color-*` in `app/globals.css`, so they render nothing. Mapping them to theme tokens there is one small
    change but alters hover/background colours app-wide; it needs a visual review of its own.
    **Owner (2026-12-09): fix this immediately after UF-15 is merged**, in its own branch from `dev`
    (`fix/uf-16-theme-tokens`), with before/after screenshots of the shared components at 393 px and 1366 px.
  - **Before go-live (P5-05, owner 2026-12-09):** the site has no privacy policy or terms pages; counsel supplies them and the
    landing-page footer links them (listed in `CLAUDE.md` → "Before go-live").


- **From UF-13 (next-of-kin account resolution):**
  - Server paths: `register` (`resolveRegistrationNextOfKin` in `models/auth/query.ts`, through the public rate-limited
    `resolveRegistrationAccount`), `requestNextOfKinChangeAction` and staff `updateNextOfKinAction` (both through
    `resolveNextOfKinAccount`, `lib/services/next-of-kin-bank.service.ts`). The forms send `bankCode` (added to
    `nextOfKinSchema` and registration `step3`); the bank name and account name stored are the bank's.
  - Signed-in lookup for the dialog: `resolveNextOfKinAccountNameAction` (any signed-in user, 30 lookups/hour per user,
    returns only the account name and `nameSharesToken`). It does **not** run the A-22 duplicate check: a next of kin may
    hold an account that is also a member's (e.g. a spouse who is a member).
  - Warning, not block (OQ-41, owner decision 2026-12-09): `nextOfKinNameSharesToken` (titles/initials ignored). Change requests store
    `bankCode` and `nameSharesToken`; the review queue shows the warning, and a pending request without `bankCode`
    (made before UF-13) is flagged and cannot be approved (`NEXT_OF_KIN_UNVERIFIED_REQUEST`).
  - Legacy `'Not Specified'` values: `displayNextOfKinValue` / `hasNextOfKinBankAccount` / `nextOfKinFormValue`
    (`lib/domain/next-of-kin.ts`); used by `NextOfKinCard`, the settlement case card and the edit dialog defaults.
  - No migration (no `NextOfKin.bankCode` column): the dialog finds the code from the stored bank name in the bank list.
  - **UF-14:** the profile-change queue's NEXT_OF_KIN summary is now two to three lines (account + warning); keep them
    when reworking that table for phones. **UF-15:** `NextOfKinCard` still shows the full account number on the
    member's own profile (pre-existing; mask it if the owner wants list-style masking there too).

- **From UF-16 (theme tokens):**
  - `app/globals.css` `@theme inline` now defines the shadcn names as aliases of the theme: `muted`/`accent` →
    `surface-container`, `card`/`popover` → `surface`, `*-foreground` → `on-surface` / `on-primary` / `on-secondary`,
    `destructive` → `error`, `border` → a new `--border` variable (light: `outline-variant` at 35 %, dark: the dark
    `outline-variant`, 12 % white). Dark mode follows because the aliases point at the variables `.dark` already overrides.
  - Effect: filter "segmented" controls, table headers, hover rows, menu highlights, cards and explicit `border-border`
    borders now show their intended subtle colours; the base "ghost" border (`outline-variant/15`) is unchanged.
  - Use theme names (`surface-container`, `on-surface`, `error`, …) in new code; the shadcn names stay for the shared
    `components/ui/*`. Before/after screenshots of admin and member screens at 393 px and 1366 px are in the PR.

- **From UF-14 (admin mobile pass: tables and queues):**
  - Shared mobile primitives: `ScrollableTable` (`components/ui/ScrollableTable.tsx`, edge fades + `Swipe for more →` hint, wired into shared `<Table>` in `components/ui/table.tsx` as well as custom admin tables), `HorizontalScrollStrip` (`components/ui/HorizontalScrollStrip.tsx`, single-row `flex-nowrap overflow-x-auto` with edge fades and `scrollIntoView({ inline: 'center' })` whenever `activeKey` changes), and opt-in `mobileSheet` + `DialogBody` on `components/ui/dialog.tsx` (full-height `h-[94dvh]` phone sheet with pinned header/footer and scrollable body; forms directly inside `<DialogContent mobileSheet>` must use `className='flex min-h-0 flex-1 flex-col'`).
  - `DataTable` (`components/molecules/DataTable.tsx`) accepts an optional `renderMobileRow` prop for stacked mobile cards below `md` while keeping the desktop table & Playwright `tr` selectors intact on `md+`; `TablePagination` wraps cleanly on 393 px phones.
  - UF-05 follow-up: `/admin/settings` tab strip (`AdminSettingsClient.tsx`) wraps its tabs (four since UF-15 removed the mock notifications tab) in `HorizontalScrollStrip` (`activeKey={activeTab}`) so selecting **Society** scrolls it into view at 393 px.
  - UF-07 follow-ups: `buildMembersExportCsv` (`lib/services/members-query.service.ts`) exports `EXPORT_MAX_ROWS = 50_000` and reports `truncated` / `maxRows`; `/api/admin/members/export` emits `X-Export-Row-Count`, plus `X-Export-Truncated: true` and `X-Export-Limit` when capped (also audited); `MembersData.tsx` shows a `toast.warning` when truncated and clears `rowSelection` whenever search or filters change (keeping selection across page/size/sort).
  - Shortened admin search placeholders keep a full `aria-label` (and the same `title` tooltip) naming every field searched and, where the box has no button, "then press Enter" (loans, savings plans, members via `table.filters.search.label`, receipts, reversals, activity log, profile changes, settlements). Keep that pattern for new search boxes.
  - Merged with UF-15/UF-16 (review, 2026-12-09): the filter chips keep `text-on-primary` and gain `shrink-0`; the phone staff cards in `AdminSettingsClient` use the same status (`isActive`, Active / Deactivated), role labels (Owner / Admin) and theme colours as the desktop table.

## Status

| Step | Status | Notes |
|---|---|---|
| UF-01 | Done | Sticky `h-dvh` sidebar with independent nav scroll & document-level main scroll; plain `Add member` link (`MEMBERS_CREATE`); unused `AddPopUp` and `PublicHeader` removed; 4+More mobile bottom bar with sheet for admin and member (floating `+` removed); mobile header logo; `getValidSessionUser` for `/` ("Go to dashboard" when signed in, Login/Register when MFA-pending), `not-found.tsx`, `error.tsx`, and `UnauthorizedActions` |
| UF-02 | Done | Public rate-limited bank lookup for registration (`rate_limit_counters`, OQ-39), server re-resolution in `register`, values kept on Back/Next, 18+ date of birth with empty defaults, mobile stepper label and home link; see notes |
| UF-03 | Done | `lib/domain/audit-classification.ts`, `queryAuditEvents` classification filter (`in`/`notIn`), URL-backed debounced instant search & type filter on `/admin/activity` |
| UF-04 | Done | Backup codes Copy all / Download .txt, back link; `TrustedDevice` + `lib/services/trusted-device.service.ts`, "don't ask on this device" on `/login/mfa`, trusted-devices list on `/security`, revocation on every trigger; setting `mfaTrustedDeviceDays` (7); see notes |
| UF-05 | Done | Society settings field registry (`lib/domain/society-settings-fields.ts`), OWNER + step-up actions (`models/admin/society-settings-actions.ts`), **Society** tab (`SocietySettingsTab.tsx` in `AdminSettingsClient.tsx`), `allowStaffEnrolSavings`/`allowStaffEnrolEAjo` default-off switches hiding buttons & gating server actions (`STAFF_ENROLMENT_DISABLED`), `EnrolOnBehalf` bottom spacing, OQ-23 updated; see notes |
| UF-06 | Done | Dashboard reads real data only: recent admin actions = latest 8 staff `AuditEvent`s that changed data (`getChangesDataWhere`, actor account role OWNER/ADMIN), each linking to `/admin/activity?q=<eventId>`, shown only with `AUDIT_READ`; queue card counts receipts / pending applications (`/admin/members?status=pending`) / profile changes with readable links; system health removed; 2 × 2 stat cards on phones; "+N approved this week" from `Membership.approvedAt`; see notes |
| UF-07 | Done | `Membership.legacyMembershipNumber` migration (`20261208170200_uf_07_legacy_membership_number`) + `showLegacyMembershipNumber` setting; shared `MembershipNumber` component; `MEMBERS_READ`-guarded audited (`MEMBERS.EXPORTED`, `READ`) UTF-8 BOM CSV export (`/api/admin/members/export`, all pages or selected rows); `Add member` button (`MEMBERS_CREATE`); newest-first default sort (`createdAt desc`) & old-number search; `createMemberAction` `MEMBER.CREATED` audit, field-level duplicate errors, and success state with "Add another"; P5-04 import `legacy_membership_number` mapping; see notes |
| UF-08 | Done | `summariseSavingsTermRates` / `formatRatePercent` (`lib/domain/rate-policy.ts`), shared `RateSummary` (staff "View rates" popover, member "See all rates" bottom sheet), admin card menu with padded items and confirmed Deactivate; see notes |
| UF-09 | Done | `lib/domain/bank-name-policy.ts` (`STRICT` / `PARTIAL` / `RELAXED`, default `PARTIAL`, titles & initials ignored); `bankNamePolicy` & `mfaTrustedDeviceDays` in Settings → Society; migration `20261209114000_uf_09_bank_name_policy` (`BankAccount.nameCheckOverride*`, `NotificationEventType.BANK_POLICY_CHANGED`); enforced in registration, add-bank, bank-details & primary switches (`BANK_NAME_POLICY_MISMATCH`), live `getProfileCompletion`, and unapproved withdrawal/payout gates (already-approved payouts unaffected); staff override with ≥ 10-char reason + step-up + `BANK.NAME_POLICY_OVERRIDDEN`; one-time tightening notifications; withdrawal dispute audit metadata; flattened mobile `/banks` layout; OQ-40 & `schema-design.md` updated |
| UF-10 | Done | Member detail mini-dashboard: `getMemberOverviewForStaff` (`models/members/query.ts`) + `loadMemberOverview` (`lib/services/member-overview.service.ts`), per-card permissions in `lib/domain/member-overview.ts`; cards Open items / Wallet / Savings / Loans (write-off aware) / E-ajo / Guarantees in `MemberOverview.tsx`; old number shown with `MembershipNumber` and edited by `MEMBERS_CREATE`/OWNER (`updateLegacyMembershipNumberAction`, audit `MEMBER.LEGACY_NUMBER_CHANGED` with old/new value, case-insensitive duplicate = field error); `showLegacyMembershipNumber` in the Society tab; see notes |
| UF-11 | Done | Unified `MemberPageHeader` + container across member dashboard/hubs/wallet/guarantees (dropped redundant "Back to Dashboard" links); greeting first with `MembershipNumber` (`showLegacyMembershipNumber` read on server) above compact collapsible `SocietyAccountBanner` (narration always uses canonical new number); wallet card CTA clarified ("Manage wallet"); mobile list layout for recent activity, withdrawal history, and e-ajo schedule; compact 2-column stat grids (total wide) on Savings, Loans, and Wallet hubs; phone-friendly `max-h-[90dvh]` receipt upload dialogs with pinned footers preserving P4-06 optimistic states; see notes |
| UF-12 | Done | Shared Lagos date formatter `lib/domain/format-date.ts` (`formatDate` "15 May 1992", `formatDateTime`, `formatMonthYear`); profile reordered (summary with `MembershipNumber` + setting, photo, personal, next of kin, masked bank accounts, change requests), no role badge, "None" for empty interests; `/savings/new` without a product redirects to the plans list; loan form guarantor field stacks on phones and terms are a 3-column grid; `StickyFormActions` sticky submit on loan/savings/e-ajo forms, 16 px inputs; see notes |
| UF-13 | Done | Next-of-kin bank account resolved with the bank on registration step 3, the member's change dialog and the staff direct update (bank from the list, read-only account name, server re-resolves; `lib/services/next-of-kin-bank.service.ts`, `lib/domain/next-of-kin.ts`); no name-match rule, warning only when the name shares nothing with the next of kin (OQ-41: owner chose warn, 2026-12-09); `register` no longer stores `'Not Specified'` (skipped or complete), legacy rows shown as "Not provided"; pre-UF-13 pending change requests cannot be approved (`NEXT_OF_KIN_UNVERIFIED_REQUEST`); see notes |
| UF-14 | Done | Shared `ScrollableTable` (edge fades + swipe hint, wired into `<Table>`), `HorizontalScrollStrip` (single-row scrollable tabs/chips with active scroll-into-view, including `/admin/settings` **Society** tab), `DataTable` `renderMobileRow` + `TablePagination` wrap, and opt-in `DialogContent mobileSheet` + `DialogBody` full-height phone sheets across admin screens (verification, disbursements, members, loans, savings, e-ajo, wallet withdrawals, reversals, reconciliation, settlements, recovery, profile changes, activity log, notifications, policy updates, settings & jobs); shortened clipped admin search placeholders; UF-07 follow-ups (`EXPORT_MAX_ROWS` truncation headers/audit + warning toast, clearing member row selection on search/filter change); verified 0 horizontal overflows across all 20 admin routes at 393 px & 1366 px; see notes |
| UF-15 | Done | Untrue marketing/dummy copy removed (landing stats, testimonials, payout card, encryption/guarantee claims, login "2,500+ members" and "Regulated", savings "physical asset backing", "Just now"); mock "Notification preferences" settings tab removed, staff status from `isActive`; `style-test` page deleted; "e-ajo" / "plan" wording and sentence-case buttons; member hub container from the page; dead colour classes in app code replaced; see notes |
| UF-16 | Done | Theme tokens (owner follow-up to UF-15): shadcn colour names (`muted`, `card`, `popover`, `accent`, `destructive`, `border`, `*-foreground`) mapped onto the theme in `app/globals.css`, light and dark; see notes |
