# UI and functionality fix plan ("fix waves" FW1–FW4)

Owner review of 2026-12-08 (`ui review` PDF), plus a mobile audit of the member and admin screens
(Pixel 5 viewport, 393 px, e2e seed data). This happens **before guide wave 9 (P5-05)**.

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
| FW1 | UF-01 App shell, sidebar and navigation | `fix/uf-01-app-shell-navigation` | Q1, Q2 |
| FW1 | UF-02 Registration form | `fix/uf-02-registration-form` | — |
| FW1 | UF-03 Activity log filters and classification | `fix/uf-03-activity-log` | — |
| FW1 | UF-04 Security page: backup codes and navigation | `fix/uf-04-security-page` | — |
| FW2 | UF-05 Society settings tab and enrol-on-behalf switches | `fix/uf-05-society-settings-enrolment` | Q3 |
| FW2 | UF-06 Admin dashboard: real data only | `fix/uf-06-admin-dashboard` | Q4 |
| FW2 | UF-07 Members list: export, add, default sort | `fix/uf-07-members-list` | — |
| FW2 | UF-08 Savings product cards (admin and member) | `fix/uf-08-savings-product-cards` | Q5 |
| FW3 | UF-09 Bank name-match policy | `fix/uf-09-bank-name-policy` | Q6 |
| FW3 | UF-10 Member detail mini-dashboard (admin) | `fix/uf-10-member-detail-overview` | — |
| FW3 | UF-11 Member mobile polish: dashboard, hubs, wallet | `fix/uf-11-member-mobile-hubs` | — |
| FW3 | UF-12 Member mobile polish: profile, banks, forms | `fix/uf-12-member-mobile-forms` | — |
| FW4 | UF-13 Next-of-kin account resolution | `fix/uf-13-next-of-kin-resolution` | — |
| FW4 | UF-14 Admin mobile pass (tables and queues) | `fix/uf-14-admin-mobile` | Q2 |
| FW4 | UF-15 Copy and dummy-content sweep, final mobile check | `fix/uf-15-copy-sweep` | — |

Why the steps are grouped this way:

- **FW1** is the shell (sidebar, bottom bar, header, layouts), which every later visual step sits on, plus
  three independent screens.
- **FW2** needs the shell. UF-05 also creates the society-settings tab that UF-09 extends in FW3.
- **FW3:** UF-09 needs UF-02's public account-resolution path and UF-05's settings tab. UF-11 and UF-12
  need UF-01's bottom bar and header. UF-10 needs UF-05's enrol switches, because it rearranges the same
  page.
- **FW4:** UF-13 changes the same account-resolution code as UF-09. UF-14 builds on UF-06 and UF-07.
  UF-15 is the final sweep.

---

## FW1

### UF-01 App shell, sidebar and navigation

**Files it owns:**
- `components/layout/Sidebar.tsx`, `MobileBottomBar.tsx`, `AddPopUp.tsx`, `Header.tsx`
- `app/admin/layout.tsx`, `app/dashboard/[users]/layout.tsx`
- `components/common/Logo.tsx`
- the root route handling in `proxy.ts` / `app/(public)/page.tsx`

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
  readable. Show 4 main items plus **More**. More opens a sheet with the rest of the permitted sections,
  Settings and Logout.
- Member: today 6 items are squeezed in. "My Savings" wraps onto two lines, "Dashboard" touches the edge,
  and Notifications and Profile can only be reached from the avatar. Use 4 items (Home, Savings, Loans,
  E-ajo) plus **More** (Wallet, Guarantees, Notifications, Profile, Bank accounts, Security, Logout).
  Labels on one line. Add `pb-[env(safe-area-inset-bottom)]`.
- Remove the floating green "+" on admin mobile, which covers content. "Add member" lives in More.

**Header on mobile.**
- Show the logo (or the page title) on the left. Today the bar is empty apart from icons on the right
  (`w-[90%]`, right-aligned).

**Navigation to `/` (PDF "Navigation").**
- A signed-in user who opens `/` is sent to `homePathFor(role)`, using the same rule `proxy.ts` uses for
  `/login`.
- The logo and "Return home" links (`app/error.tsx`, `app/not-found.tsx`, `UnauthorizedActions.tsx`)
  then land on the dashboard. See **Q1** for whether signed-in users should still be able to see the
  landing page.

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

### UF-04 Security page: backup codes and navigation

**Files it owns:** `app/(account)/security/page.tsx` (plus a small component if it is split).

- After MFA is enabled, add **Copy all** (clipboard, with a "Copied" toast) and **Download .txt** for the
  backup codes. The file is `crystal-kairos-backup-codes-YYYY-MM-DD.txt` and holds the codes plus a
  one-line warning.
  - The codes are never stored in local storage or the URL.
  - Keep "I have saved these codes".
- `app/(account)` has no layout, so the page has no header, sidebar or bottom bar. On a phone a member has
  no way back. Add a back link to the user's home (`homePathFor`), and check the page at 393 px.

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
   - *KYC documents*: replace it with **Pending applications**, the count of `PENDING` memberships,
     linking to `/admin/members?status=pending`. Do this, or remove the row (Q4).
   - *Profile changes*: keep. Fix the red "Review" text on the blue card, which cannot be read.
   - **Start queue processing**: keep it pointing at `/admin/verification`.
   - Remove the "identity documents" wording.
3. **System health card.** Today it is hard-coded ("Operational", 100% bars, "Last checked: Just now").
   - Remove it, or replace it with real checks (Q4):
     - *Scheduled jobs*: the latest `JobRun` per set compared with `jobStaleAlertHours`.
     - *Email delivery*: FAILED notification rows in the last 24 h.
     - *Ledger*: `reconcile:ledger` status if it is cheap; otherwise leave it out.
   - **No dummy values anywhere.** SMS is not built, so it must not appear.
4. **Stat cards on mobile:** a 2 × 2 compact grid instead of four tall cards.

### UF-07 Members list: export, add, default sort

**Files it owns:**
- `components/admin/MembersData.tsx`, `MembersFilterUI.tsx`, `components/tables/membersColumns.tsx`
- the members query
- `app/admin/members/new/*`, `createMemberAction`

- **Download (PDF).**
  - CSV export of exactly what the table shows: the same filters, search and sort, all pages (not only
    the current page), or only the selected rows when rows are selected.
  - Put it behind a permission (the members-view permission plus an audited
    `MEMBERS.EXPORTED` event).
  - Mask account numbers the way list views do; include no bank details unless the owner asks.
  - Open the CSV in Excel (UTF-8 BOM) and test it.
  - An `.xlsx` is optional; CSV is enough unless the owner wants Excel formatting.
- **Add member button** on the members page, linking to `/admin/members/new` (`MEMBERS_CREATE` only).
- **Default sort: newest first** (`createdAt desc`). The user can still change it.
- **New member page:**
  - Add an audit event to `createMemberAction` (it has none).
  - Show a clear success state ("Set-password email sent to …") with "Add another".
  - Make sure a duplicate email gives a field error.
  - Optional fields for existing members (phone, joined date, membership number from the old records)
    only if the owner wants them; otherwise leave them to the member at first sign-in. Ask with Q3.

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
- "Select all terms" already exists on the product form (`SavingsProductForm.tsx`, "Select all terms
  (1–12 months)"). See **Q5**: the owner may mean another screen.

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
  - **Normalising names:** case-insensitive; punctuation and extra spaces removed. What to do with titles
    and initials is in Q6.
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
  - The rule applies to members and staff alike. Staff override is today's behaviour; keep it audited,
    or remove it (Q6).
- **Tightening the policy:**
  - **Not stored:** compliance is computed when it is read. `getProfileCompletion` treats the primary
    account as missing when it fails the current rule. Every product and payout gate then blocks, exactly
    like "no bank account", without a migration and without stale flags.
  - **Notify** affected members once: a new catalogue event `BANK_POLICY_CHANGED`, or an
    `ADMIN_BROADCAST` to the affected list. In-app and email: "Update your bank account or make a
    matching account primary".
  - **Already approved payouts and in-flight withdrawals** keep the account snapshot they were approved
    with (`WalletWithdrawal` already stores bank name, number and account name at request time). Confirm
    with Q6.
- **Disputes:** each withdrawal already stores which account it used. Add the policy in force and the
  match result to the request's audit metadata (no full account number).
- **Banks page on mobile:** the double card nesting wastes width on phones; flatten it while changing
  this page.
- Docs:
  - Update `docs/decisions/open-questions.md` with the owner decision.
  - Update `schema-design.md` only if a column is added. None is planned.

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

## Owner questions (answer before the wave that needs them)

- **Q1 (FW1, UF-01):** should a signed-in user who opens `/` always be sent to their dashboard, or see
  the landing page with a "Go to dashboard" button? The plan assumes the redirect, which is what the PDF
  asks for.
- **Q2 (FW1/FW4):** which 4 items go in the admin mobile bottom bar? Proposed: Dashboard, Payments
  (verification), Members, Payouts, plus More.
- **Q3 (FW2, UF-05/UF-07):**
  - Do both enrol switches default to off, and does the owner alone change them? The plan assumes yes.
  - Should "New member" also take a phone number or an old membership number for existing members?
- **Q4 (FW2, UF-06):**
  - Should System Health be removed, or replaced with the real checks listed (scheduled jobs, email
    delivery)?
  - Should "KYC documents" be replaced by "Pending applications", or removed?
- **Q5 (FW2, UF-08):** "Select all" for durations already exists on the savings **product** form. Did you
  mean another screen: the staff "Enrol in savings plan" dialog, or the member's subscribe form?
- **Q6 (FW3, UF-09):**
  - **Names:** ignore titles (Mr, Mrs, Alhaji, Chief…)? Count an initial ("T.") as a match for a name
    starting with that letter?
  - **Staff exception:** can staff override a mismatch with a recorded reason, or is the rule absolute?
  - **Tightening the policy:**
    - Are approved-but-unpaid loan disbursements and wallet withdrawals still paid to the account they
      were approved with?
    - Is there a grace period before features are blocked?

## Notes for later steps

(Each step adds its hand-over notes here in its own PR.)

## Status

| Step | Status | Notes |
|---|---|---|
| UF-01 | Not started | |
| UF-02 | Not started | |
| UF-03 | Not started | |
| UF-04 | Not started | |
| UF-05 | Not started | |
| UF-06 | Not started | |
| UF-07 | Not started | |
| UF-08 | Not started | |
| UF-09 | Not started | |
| UF-10 | Not started | |
| UF-11 | Not started | |
| UF-12 | Not started | |
| UF-13 | Not started | |
| UF-14 | Not started | |
| UF-15 | Not started | |
