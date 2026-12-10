@AGENTS.md

# Crystal Kairos — working notes for Claude sessions

Web app for a Nigerian cooperative society (savings, loans, e-ajo, wallet). Payments happen
offline; members upload receipts and staff confirm them. Read this file first in every new
session, then the relevant section of the implementation guide.

## Source of truth

- `crystal_kairos_implementation_guide_v2.md` — the implementation plan (Revision 2). Each guide
  step is one PR on its own branch; the remaining steps are delivered in dependency-ordered
  **waves** of at most three parallel steps — see "Delivery plan" below. §0 "Non-negotiable engineering rules", §2 policies, §4.1 state
  transitions, §7 definition of done, Appendix A (owner decisions `D-xx`), Appendix B (reviewer
  assumptions `A-xx`, tag code/tests with `// ASSUMPTION A-xx`), Appendix C (golden examples).
- `Crystal_Kairos_PRD_v1.1.md` — product requirements.
- `docs/decisions/` — `schema-design.md`, `state-machines.md`, `open-questions.md`. **Any schema
  change must update `schema-design.md` (and `state-machines.md` for status enums) in the same PR.**
- If a guide rule looks wrong or contradicts the code: stop, record it in
  `docs/decisions/open-questions.md`, implement the conservative behaviour, and ask the owner.

## Where we are coming from

- Merged to `dev`: P1-01 … P1-08, P2-00 … P2-07, P3-01, P3-02, P3-02B, plus two hardening PRs:
  - P3-02B follow-up (PR #67): concurrency-safe profile-change review, `BANK_DETAILS` flow,
    bank-account delete rules, server-side bank-name resolution, redaction, member history UI.
  - P1-07 follow-up (PR #68): MFA login challenge enforced (proxy + guards), single-use TOTP and
    backup codes, per-session step-up, step-up on permission changes / MFA reset / bank-detail
    requests by MFA members. Open owner question: OQ-10 in `docs/decisions/open-questions.md`.
  - Testing fix `fix/passport-photo-and-loan-guarantor-consent` (from `dev`, not a guide step): members can
    upload a passport photo on their profile (`uploadPassportPhotoAction`, private `passport-photos` storage;
    the profile check now looks at the member's own `passport-photos` files), and a new **Guarantees** page
    (`/dashboard/<member>/guarantees`, `getMyLoanGuaranteeRequests`) lets a loan guarantor accept, decline
    (incl. revised terms) or withdraw; the dashboard and Loans page show a notice when a request is waiting.
  - Testing fix `fix/dashboard-wallet-and-savings-wallet-feedback` (from `dev`, not a guide step): the dashboard
    wallet card now reads the journal wallet (`getUserLedgerBalances` → `getWalletSummary`; returns
    `availableWallet`/`heldBalance` too) instead of legacy `WALLET_TOPUP`/`WALLET_WITHDRAWAL` transactions, and
    savings "Apply wallet" shows a "paid from your wallet" message.
  - Testing fix `fix/receipt-confirmation-timeout`: confirming a daily/weekly savings receipt exceeded Prisma's 5 s
    interactive-transaction limit on the hosted DB (P2028) because `recalculateLateness` checked every future period.
    It now skips untouched future `PENDING` periods, and `lib/prisma.ts` sets `transactionOptions`
    (`maxWait` 10 s, `timeout` 30 s) for all interactive transactions.
  - Testing fix `fix/testing-round2-login-and-ui`: login no longer reports "invalid email/password" after a
    successful sign-in from `/login?error=session_expired` (next-auth read `error` from the callback URL, which
    defaulted to the current address); route `loading.tsx` for `/admin` and `/dashboard/[users]`, skeleton rows in
    `DataTable`; profile-change queue Refresh now shows the reloaded list; admin view of a passport photo no longer
    says "you can replace it"; "select all terms" on the savings plan form; subscribe-form estimate for daily and
    weekly plans (`lib/domain/savings-estimate.ts`, client-safe).
  - Testing fix `fix/testing-round3-loan-settings-and-savings`: admin Loans page links to `/admin/loans/settings`
    (shown with `LOAN_SETTINGS_MANAGE`); the Guarantees page also lists e-ajo guarantees (`EAjoGuaranteesSection`,
    accept/decline via `decideGuarantorRequestAction`) and the dashboard notice points there for both kinds; the
    member Savings Hub button is "Browse savings plans" (members never create plans) and withdrawn/cancelled plans are
    under "Closed plans"; `SavingsDetailsClient` uses staff wording (member name, "the member") when `canAct` is false.
  - Testing fix `fix/testing-round4-pdf-bank-unauthorized`: `/api/files/[id]`, `/api/receipts/[name]` and
    `/api/guarantees/[id]/evidence` now stream the file through the app (`lib/storage/deliver-file.ts`) with its
    content type and a file name with an extension, instead of redirecting to Cloudinary (raw downloads had no
    `.pdf`); the admin loan page shows "Pay the loan to" (primary, else oldest account; full number only with
    `LOANS_DISBURSE`) and the member's application/offer screens name the payout account (`getLoanPayoutAccount`);
    unauthorized page buttons stacked; staff-creation form opts out of password-manager autofill.
  - Fix `fix/wallet-apply-confirmation` (owner decision 2026-12-07, from the P5-01 review): every member wallet payment
    (loan, loan fee, e-ajo month, savings) asks for confirmation in `WalletApplyConfirmDialog`
    (`components/wallet/`) — when the amount needed is ≥ the available wallet the whole wallet is applied, otherwise only
    the amount needed (`describeWalletApplication`, `lib/domain/wallet-apply.ts`). `applyWallet` in `MEMBER` mode with
    per-target amounts but no total is now capped at those amounts (a smaller wallet is applied in full) instead of
    spending the whole wallet.
- **UI fix waves FW1–FW4 (before guide wave 9):** the owner's UI review of 2026-12-08 is planned in
  `docs/plans/ui-fix-waves.md` (steps UF-01 … UF-15, branches `fix/uf-NN-…`). Commands: `Start fix wave FWn[, step UF-NN]`,
  `Continue fix wave FWn`, `Rebase fix wave FWn`. Fix-wave rules, file ownership and status are in that file; P5-05 waits
  until FW4 is merged.
  - **UF-07 (done):** `MEMBERS.EXPORTED` is in `AuditAction` and `READ_AUDIT_ACTIONS`; new members are audited as
    `MEMBER.CREATED`. Old membership numbers are `Membership.legacyMembershipNumber`, shown with
    `components/members/MembershipNumber.tsx`.
  - **UF-10 (done):** `showLegacyMembershipNumber` is in the Society tab; staff with `MEMBERS_CREATE` (or the OWNER) add,
    correct or remove a member's old number on the member detail page (audited `MEMBER.LEGACY_NUMBER_CHANGED`, old and
    new value). The page shows the member mini-dashboard (`getMemberOverviewForStaff`), one card per permission.
  - **UF-11 / UF-12 (from the UF-07 review, 2026-12-09):** `MembershipNumber` shows the old number by default
    (`showLegacy` defaults to `true`, the staff view). On every member screen pass
    `showLegacy` = `await getSocietySetting('showLegacyMembershipNumber')`, read on the server, so turning the setting
    off hides the old number from members everywhere. Copy (and the payment narration) must keep using the new number.
  - **UF-14 (from the UF-07 review, 2026-12-09), members list and export** (`MembersData.tsx`,
    `lib/services/members-query.service.ts`):
    - The CSV export stops at 50,000 rows (`EXPORT_MAX_ROWS`) without saying so. Tell staff when the export was cut
      short (e.g. an `X-Export-Truncated` header the client turns into a toast, or a refusal asking them to filter first).
    - Ticked rows stay ticked when the search or filters change, and "Download selected" then exports those rows and
      ignores the filters. Clear the selection when a filter changes, or show which selected rows are outside the
      current results.
  - **UF-15 (from the UF-07 review, 2026-12-09):** in the members CSV, phone numbers start with an apostrophe
    (`'+234…`): the shared `csvCell` (`lib/domain/csv.ts`) prefixes it so Excel never reads `+…` as a formula, and Excel
    shows it. Ask the owner whether to keep it (and explain it next to the Download button) or export phones without the
    `+` (`234…`, which needs no prefix). Don't remove the prefix from `csvCell` itself: the reconciliation export relies on it.
  - **UF-16 (done, theme tokens):** the shadcn colour names (`muted`, `card`, `border`, `accent`, `popover`, `destructive`,
    `*-foreground`) are aliases of the theme in `app/globals.css`; prefer the theme names in new code.
  - **UF-06:** "recent actions that changed data" must use `getChangesDataWhere()` / `isDataChangingAuditEvent()` from
    `lib/domain/audit-classification.ts`: failed, denied and blocked attempts changed nothing and are left out.
  - **UF-14:** on a phone (393 px) the `/admin/settings` tab strip (`AdminSettingsClient.tsx`, five tabs, scrolls
    sideways) leaves the last tab, **Society** (UF-05), off-screen even while it is selected, so nothing shows which tab
    is open. Scroll the selected tab into view (or wrap/stack the tabs) in the admin mobile pass (UF-05 review, 2026-12-09).
- Everything still to do is in the **Delivery plan** below: Phase 3 (P3-03 … P3-11),
  Phase 4 (P4-01 … P4-07) and Phase 5 (P5-01 … P5-05).

## Git workflow

- `dev` is the integration branch. **Never commit or push to `dev` directly.** The owner merges PRs.
- Every guide step gets its **own branch, created from the latest `origin/dev`**, named exactly as
  in the Delivery plan table (the guide's branch names). Never stack one step's branch on another
  step's branch.
- One guide step per branch; don't bundle unrelated refactors (guide §0). Open a PR only when the
  owner asks.
- **Push only to the branch named for the step** (Delivery plan table, or `docs/plans/ui-fix-waves.md`
  for fix waves). Never create or push any other branch: no session-named branches (`claude/…`), no
  temporary or "backup" branches (owner, 2026-12-08: the repository must not collect meaningless
  branch names). If a Claude cloud session is told it may only push to a session-specific branch, do
  not push there: ask the owner for permission to push the step's branch, and wait.

## Delivery plan (remaining guide steps)

### Owner commands

- **`Start wave N`** — work on every step of wave N that is not yet merged, each on its own branch
  from `origin/dev`, following "How a session uses this plan". Check first that all earlier waves
  are merged; if not, say which steps are missing and stop. Ask the wave's owner-gate questions
  that are still open. Report at the end per step: branch, what was done, test results, open issues.
- **`Start wave N, step PX-YY`** — the same, for one step only (e.g. `Start wave 1, step P3-04`).
  Use this to run one session per step; a whole wave in one session is a lot of work.
- **`Continue wave N`** — resume unfinished steps of wave N from their existing branches.
- **`Rebase wave N`** — after the owner merged some of wave N, rebase its other open branches onto
  `origin/dev`, fix conflicts, re-test and push. **Never rename or edit a migration while rebasing**
  (see "Database migrations" below).
- **`Wave status`** — report merged / in-progress / not-started steps and the current wave.

### How a session uses this plan

1. Read this file, then run:
   ```bash
   git fetch origin
   git branch -r --merged origin/dev | grep -E 'p[345]-'      # steps already merged
   git ls-remote --heads origin 'refs/heads/*p[345]-*'        # step branches that exist (in progress or merged)
   ```
   (The `p3-02`/`p3-02b` branches in that output are finished, earlier work.)
   The **current wave** is the lowest-numbered wave that still has a step not merged into `dev`.
   (Cross-check with the Status table at the end of this section.)
2. Only work on steps of the current wave. Before starting a step, confirm every step in its
   "Depends on" column is merged into `dev`. If the wave has an **owner gate**, ask the owner first.
3. For each step: `git checkout -b <branch> origin/dev`, re-read the step in the guide (and the
   policy sections it cites), implement, test (§7 definition of done), push the branch, report.
4. If a step's branch already exists on `origin` (started in an earlier session), continue on it:
   `git checkout -b <branch> origin/<branch>` and `git rebase origin/dev` if `dev` moved.

### Rules for parallel work

- **At most three steps in progress at any time** — never more, even across sessions. A step is
  "in progress" from the moment its branch exists until it is merged into `dev`.
- Steps in the same wave do not depend on each other and may be developed simultaneously (one
  session switching between branches/`git worktree`s, or one session per step).
- **A wave starts only when every step of the previous wave is merged into `dev`.** (Each wave's
  steps depend on earlier waves, so finishing the wave keeps the dependency order of guide §6.)
- **After any merge into `dev`, rebase the wave's other open branches onto `origin/dev`**, re-run
  `pnpm prisma generate`, the tests and the build, and push (`git push --force-with-lease` on
  that step's own branch only).
- **Migrations in parallel branches:** see "Database migrations" below — in short, never rename,
  edit or delete a migration once its branch has been pushed.
- **Shared files:** keep edits to shared files small and in your own area so parallel branches
  merge cleanly — `prisma/schema.prisma` (your models/enums only), `lib/services/payments.service.ts`
  (only your product's `targetType` branch in confirmation/reversal; put the logic in your own
  service), `lib/services/audit.service.ts` (append your actions under your domain comment),
  `docs/decisions/*.md` (your sections only), sidebar/locales (your keys only).
- **CLAUDE.md:** a step's PR updates **only its own row** of the Status table (set `Done`) plus any
  notes for later steps. Don't rewrite other rows or the plan itself in a step PR.
- Anything a later step must remember (a hook to wire, a step-up to add, an assumption) goes into
  the "Hand-over notes" column/paragraphs below in the same PR.

### Database migrations (read before creating, rebasing or pushing a migration)

Every Vercel deployment — previews of step branches included — runs `pnpm run build`, which runs
`prisma migrate deploy`. **Pushing a branch therefore applies its migrations to that deployment's
database**, and Prisma records each migration by folder name and checksum. Renaming or editing a
migration after that makes the next deploy fail (a renamed folder is re-run as "new"; an edited one
fails the checksum) and blocks every later deploy until the owner repairs the database by hand. This
happened in P3-04 and P3-05.

1. **A pushed migration is frozen.** Never rename, edit, squash or delete a migration folder once its
   branch has been pushed — not when rebasing, not when `dev` gets a later timestamp, not to tidy up.
   Prisma applies independent migrations out of timestamp order without complaint.
2. **Fix forward.** A mistake or a review change in a pushed migration is fixed with a **new**
   migration folder in the same branch.
3. **Get it right before the first push.** Before pushing a branch that adds a migration: apply it to a
   fresh local test database (`DROP`/`CREATE DATABASE`, `pnpm prisma migrate deploy`), check
   `pnpm prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` prints
   an empty migration, and run the tests.
4. **One step, own objects.** Name folders `<YYYYMMDDHHMMSS>_<step>_<what>` using the time you create
   them (e.g. `20261120143000_p3_06_wallet_lateness`). A migration changes only its own step's tables
   and enums; changes to another step's area go through the owner first.
5. **Write re-runnable SQL** where PostgreSQL allows it, so a migration that meets an object which
   already exists does not fail: `ALTER TYPE … ADD VALUE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
   `ADD COLUMN IF NOT EXISTS`, `DROP … IF EXISTS`; wrap `ADD CONSTRAINT` in a `DO $$ … $$` block that
   skips an existing constraint name. Edit the generated SQL this way **before** the first push.
6. **After a rebase, verify — don't rename.** Rebuild the local test database from scratch, run
   `prisma migrate deploy` and the empty-diff check from rule 3. If something is missing, add a new
   migration. Before `git push --force-with-lease`, run
   `git diff --name-status --find-renames origin/<branch> HEAD -- prisma/migrations`: it may only show
   `A` (added) lines. Any `R`, `M` or `D` line means a pushed migration changed — undo that first.
7. **If a deploy fails with a migration error** (`P3009`, `P3018`, "already exists"), stop. Do not edit
   or rename migrations to make it pass. Report the failing migration and the exact recovery command to
   the owner (usually `pnpm prisma migrate resolve --rolled-back <failed_migration>` against that
   database, after restoring any renamed folder). Only the owner runs commands against deployed databases.
8. **Never reset or `db push`** against any deployed database; `migrate reset` is for local test
   databases only.

### Waves

| Wave | Step | Branch | Depends on (must be in `dev`) |
|---|---|---|---|
| 1 | P3-03 Savings workflows | `feat/p3-03-savings-workflows` | P2-02, P2-03, P2-05, P2-07 ✓ |
| 1 | P3-04 Loan workflow | `feat/p3-04-loan-workflow` | P2-02 … P2-05, P2-07 ✓ |
| 1 | P3-05 E-ajo slots and payouts | `feat/p3-05-eajo-slots` | P2-02 … P2-05, P2-07 ✓ |
| 2 | P3-06 Wallet allocation and lateness engine | `feat/p3-06-wallet-and-lateness` | P3-03, P3-04, P3-05 |
| 2 | P4-01 Resend email provider | `feat/p4-01-resend-email-provider` | P1-01 ✓ |
| 3 | P3-06B Recovery cases | `feat/p3-06b-recovery-cases` | P3-06 |
| 3 | P3-07 Admin payment queues and dual control | `feat/p3-07-admin-payment-queues` | P3-03, P3-04, P3-05, P3-06 |
| 3 | P3-08 Wallet withdrawals | `feat/p3-08-wallet-withdrawals` | P3-06 |
| 4 | P3-09 Reversals | `feat/p3-09-reversals` | P3-06, P3-07 |
| 4 | P3-10 Reconciliation and unidentified deposits | `feat/p3-10-reconciliation` | P2-07, P3-07 |
| 4 | P4-02 Recipient-specific and in-app notifications | `feat/p4-02-notification-delivery-model` | P2-06, P4-01 |
| 5 | P3-11 Member settlement (death/exit) | `feat/p3-11-member-settlement` | P3-06B, P3-08 |
| 5 | P4-03 Email template editor | `feat/p4-03-email-template-builder` | P4-01, P4-02 |
| 5 | P4-04 Scheduled, catch-up jobs | `feat/p4-04-scheduled-jobs` | P3-03 … P3-06B, P4-02 |
| 6 | P4-05 Custom and bulk notifications | `feat/p4-05-custom-notifications` | P4-02, P4-03 |
| 6 | P4-06 Near-live dashboard refresh | `feat/p4-06-dashboard-live-refresh` | Phase 3 UI, P4-02 |
| 6 | P5-01 Financial-invariant test suite | `test/p5-01-financial-invariants` | all of Phase 3 |
| 7 | P4-07 Policy-update drafts | `feat/p4-07-policy-update-notices` | P2-05, P4-05 |
| 7 | P5-04 Schema cleanup and import workflow | `chore/p5-04-schema-and-migration-cleanup` | all legacy paths migrated (Phases 3–4 except P4-07) |
| 8 | P5-02 Browser end-to-end tests | `test/p5-02-browser-e2e` | Phases 1–4 |
| 8 | P5-03 Query performance and pagination | `perf/p5-03-query-performance` | P5-04 (don't tune legacy queries that get deleted) |
| 9 | P5-05 Launch readiness and runbooks | `docs/p5-05-launch-readiness` | everything above |

Why these groups: wave 1 is the three product workflows, which only need the Phase 2 models and
touch separate domains. P3-06 needs their obligations (and P3-04's settlement path), and P3-07
"re-runs lateness", which only exists after P3-06, so both come later. P4-01 depends on nothing
remaining and fills a free slot in wave 2. Waves 3–5 follow guide §6 dependencies. P4-06 and P5-03
both rework dashboards/queries, so they are in different waves. P5-04 deletes legacy models, so
performance work (P5-03) waits for it.

### Owner gates (ask before starting the wave)

- **Before wave 1:** cleared — the owner confirmed the accountant approved Appendix C (worked
  examples) and the chart of accounts. Loans still rely on the recorded assumptions OQ-03 (fee
  refundability) and OQ-04 (partial early settlement); proceed with them.
- **Wave 2 (P4-01):** Resend account, API key and verified domain/DNS are the owner's job. Without
  them, build and test behind the mocked provider and report what still needs credentials.
- **Wave 3:** cleared (owner, 2026-12-02): dual control needs **two different staff**; only the owner
  may stand in for both, and only when no second active eligible staff member exists (flagged
  `SINGLE_OPERATOR`) — `enforceDualControl` counts active staff only; wallet-withdrawal minimum
  **₦1,000** (A-15, `minWalletWithdrawal`); final notice **7 days** (A-10, `finalNoticeDays`).
- **Wave 4:** reversal thresholds for OWNER-only reversals (A-13).
- **Wave 5:** scheduler host for P4-04 (Render cron, GitHub Actions or the hosting platform's cron);
  rich-text (Tiptap) vs simple block editor for P4-03.
- **Wave 7:** P5-04 — re-baseline vs forward migrations (OQ-09) and whether existing members will be
  imported (import file format).
- **Wave 9:** backups/restore drill, accountant and counsel sign-offs listed in P5-05.
- **Before go-live (after all waves):** the owner asks the society's owners **OQ-38** (which opening balances the
  member import brings in and how the opening cash entry is recorded; deferred by the owner on 2026-12-07). P5-05's
  launch checklist must list it as a blocker for applying a real import.
- **Before go-live (owner, 2026-12-09, from UF-15):** the site has no privacy policy or terms of service. Counsel supplies
  them, they get public pages, and the landing-page footer links them. P5-05's launch checklist must list this.

### Hand-over notes between steps

- **Wave 1 split of work.** P3-03 owns `Savings` statuses/`durationMonths`, `SavingsLot`,
  `SavingsInterestAccrual`, `lib/domain/savings-interest.ts`, `lib/services/savings.service.ts`.
  P3-04 owns loan states, `FeeAssessment`, `lib/services/loans.service.ts`, offers/re-consent and
  disbursement. P3-05 owns `EAjoPayout`, slot snapshots, `lib/services/eajo.service.ts`. Each hooks
  into payment confirmation/reversal **only** in its own `AllocationTargetType` branch of
  `lib/services/payments.service.ts`.
- **Jobs before P4-04:** P3-03 and P3-06 write job *functions* in `lib/jobs/*.job.ts` (pure,
  idempotent, catch-up by date, callable from tests). P4-04 adds the registry, leases, cursors and
  the cron endpoint around them — it must not reimplement their logic.
- **Lateness:** P3-03 implements savings-specific forfeiture/interest functions; P3-04 uses the
  existing `recordLoanPenaltyAccrual`. P3-06 builds `recalculateLateness()` and wires all three
  products (and the review shield) into it, and calls it from payment confirmation.
- **Step-up must be added** (see "MFA and step-up" below) in P3-06B (recovery execution), P3-08
  (withdrawal request and approval) and P3-09 (reversal).
- **Dual control (A-19):** use the existing `enforceDualControl()` in `lib/authz/guards.ts`
  (P3-04 approve vs disburse, P3-06B notice vs execution, P3-08 approve vs pay, P3-09 large reversals).
- **Notifications before P4-02:** call only the public API of `features/notification`; P4-02 changes
  its internals and must keep that API working.
- **P4-01** removes Brevo: update the "Local setup" env list in this file (drop `BREVO_API_KEY`,
  add the Resend variables) in the same PR.
- **From P3-03 (savings):**
  - Jobs written (pure, idempotent, catch-up by `asOf`): `runSavingsExpiryJob` (`savings-expiry.job.ts`),
    `runSavingsForfeitureJob` (`savings-forfeiture.job.ts`), `runSavingsAccrualJob` (`savings-accrual.job.ts`),
    `runSavingsMaturityJob` (`maturity.job.ts`). **P4-04:** run them daily in that order (forfeiture before
    accrual); they take `{ asOf, notify }`.
  - **P3-06:** wire `recalculateSavingsPeriodForfeiture(tx, periodId, asOf)` and `refreshSavingsPeriodStatus` into
    `recalculateLateness()`; the savings review shield is already in `evaluatePeriodForfeiture`. Wallet
    "pay savings from wallet" must create allocations with `targetType: SAVINGS, componentType: PRINCIPAL` and then
    call `onSavingsAllocationsConfirmed` so lots exist.
  - **P3-07:** savings receipts are confirmed/rejected on the plan page (`confirmSavingsSubmissionAction`,
    `rejectSavingsSubmissionAction`, permission `SAVINGS_PAYMENTS_REVIEW`) until the unified queue replaces them.
    **Build the screen to correct a payment's value date after confirmation** (not built in P3-03, OQ-11). For
    savings, after changing the value date call `recalculateSavingsPeriodForfeiture` for the affected periods: it
    restores the lots and re-posts their interest back-dated (OQ-12).
  - **P3-09:** `onSavingsAllocationsReversed` voids lots and reverses accruals but **refuses** reversing a plan's first
    deposit (`SAVINGS_FIRST_DEPOSIT_REVERSAL`). **Implement §2.10 step 4 there:** refuse and raise an OWNER
    manual-correction task when other confirmed lots exist; return the plan to `PENDING` when it is the only lot.
  - Savings withdrawals: approve/pay/reject need `SAVINGS_PAYOUTS_MANAGE` (OQ-11; dual control counts its holders).
    Accrual rows carry `postingSeq`; only one active row per lot and date.
  - **P3-06B / P3-11:** use `Savings.withdrawalKind` `RECOVERY` / `SETTLEMENT`; reverse lot accruals the same way as
    early withdrawal in `confirmSavingsWithdrawalPayout`.
  - Legacy `Transaction` savings categories are disabled (create refused; confirm refused, reject allowed).
  - Submission/payment/disbursement numbers now use "highest existing + 1" (`nextSequenceAfter`) instead of `count() + 1`;
    concurrent writers can still collide on the unique key, so callers retry (`withSequenceRetry` in savings).
- **From P3-04 (loans).** `refreshLoanAfterPayment(tx, loanId)` re-derives instalment and loan statuses
  (ACTIVE ↔ OVERDUE, COMPLETED + guarantee release + reservation re-allocation); P3-06 should call it after
  penalty accruals/waivers and from `recalculateLateness`. `payLoanFromWallet()` already pays a loan (or its
  settlement quote) from the wallet — P3-06's `applyWallet` should reuse it, not duplicate it. The interest-recognition
  job must also recognise instalments that were paid early or settled (OQ-14). P3-07 must restrict/remove the
  legacy `createLoanForMemberAction` (admin creates loans in any status with fallback rates) and give loan receipts
  a place in the general queue (the admin loan page confirms them via `confirmPaymentSubmissionAction` for now).
  P3-09: reversing LOAN allocations must call `refreshLoanAfterPayment` and, for a loan that was COMPLETED, reopen
  it and re-reserve its guarantee (not handled yet). P4-04 registers `runLoanOfferExpiryJob`. P4-02: loans send no
  notifications yet (consent request, offer ready, re-consent, expiry, disbursement).
  Reference numbers: `lockSequence(tx, prefix)` (`lib/db/sequence.ts`) now serialises `PAY-`/`DSB-`/`SUB-`
  numbering in payment confirmation, submission creation, savings payouts and loan disbursement/wallet payments;
  every new writer of those numbers must call it inside its transaction. `disbursement.service#requestDisbursement`
  still numbers outside a transaction (P3-08 should move it into one).
  P3-04's migration keeps its original name `20261117090000_p3_04_loan_workflow` (see "Database migrations").

- **P3-05 → P3-06 (lateness/wallet).** E-ajo pieces to wire into `recalculateLateness()`:
  `accrueEAjoPenaltiesForParticipant` (catch-up, cap, shield; assesses only completed days) and
  `refreshEAjoParticipant` (payout eligibility, reservation, completion) in `lib/services/eajo.service.ts`.
  Value-date **reversal** of e-ajo accruals is not built — do it in P3-06 (accruals are on
  `EAjoPenaltyAccrual`, journal key `eajo-penalty:{periodId}:{date}`). Wallet-paid contributions must
  credit `getEAjoContributionCreditAccounts()` (liability before payout, advance receivable after) with
  `accountRefId = EAjoMember.id`, then call `afterEAjoAllocationsChanged()`. Cancellation refunds to the
  wallet with journal key `eajo-cancel-refund:{eajoMemberId}`.
- **P3-05 → P3-07.** E-ajo receipts can be confirmed from the group page
  (`confirmEAjoContributionAction`, `EAJO_PAYMENTS_REVIEW`) until the unified queue exists; keep the
  EAJO branch hooks in `payments.service.ts`. The old admin "add member" no longer creates ACTIVE
  members or confirmed transactions — it files a normal application (`joinEAjoGroup`).
- **P3-05 → P3-09.** `EAjoPayoutStatus.FAILED` exists but has no flow. EAJO_PAYOUT disbursements are paid
  only by `recordEAjoPayoutPaid` (generic `disbursePayment` refuses them). Reversing a contribution
  that was confirmed *before* the payout, after the payout is PAID, must hit `EAJO_ADVANCE_RECEIVABLE`,
  not the (already debited) contribution liability.
- **P3-05 → P4-04.** Register `runPayoutEligibilityJob` (`lib/jobs/payout-eligibility.job.ts`) and
  `runEAjoPenaltyJob` (`lib/jobs/eajo-penalties.job.ts`); both are idempotent and take `today`.
- **P3-05 → P4-02.** E-ajo sends no notifications yet. Add (guide P4-02 catalogue): guarantor
  consent requested (on `joinEAjoGroup`), guarantor decision to the applicant, application
  approved/rejected, participant cancelled (with wallet refund), payout eligible/approved/paid
  (`refreshEAjoParticipant`, `approveEAjoPayout`, `recordEAjoPayoutPaid`), contribution receipt
  confirmed/rejected. Guarantor requests are currently only shown on the member's e-ajo dashboard.
- **P3-05 → P5-04.** `AjoFeeConfig` and the legacy free-text guarantor/bank columns on `EAjoMember`
  are no longer read by the e-ajo flow. E-ajo owner decisions: OQ-16, OQ-17, OQ-18 (all resolved).
- **From P3-06 (wallet application & lateness engine):**
  - `recalculateLateness()` / `recalculateLatenessInTx()` (`lib/services/lateness.service.ts`, pure rules in
    `lib/domain/lateness.ts`) is the single idempotent lateness engine across `LOAN`, `EAJO`, and `SAVINGS`. It runs
    automatically on `confirmPaymentSubmission`, `rejectPaymentSubmission`, `reversePayment`, `applyWallet`, and
    `payLoanFromWallet`. It reverses invalidated penalty accruals (`VALUE_DATE_RECALC` + `reverseJournalEntry`),
    accrues/re-activates missing penalties, recalculates regular-savings period forfeitures, refreshes period/product
    statuses from active allocations, and returns `eligibleForRecovery`.
  - `applyWallet()` / `applyWalletInTx()` (`lib/services/wallet.service.ts`) supports `mode: 'AUTO'` (`LOAN` → `EAJO`
    only, never `SAVINGS`, for due unshielded obligations on `dueDate <= asOf`) and `mode: 'MEMBER'` (`LOAN` → `EAJO` →
    `SAVINGS` → `FEE`, including early payment and whole-loan early settlement) under `lockMembers` and `lockSequence(tx, 'PAY')`.
  - **P3-06 → P3-06B (recovery cases):** use `evaluateRecoveryEligibility` (`lib/domain/lateness.ts`) and
    `recalculateLateness` (`eligibleForRecovery` flag on `dueDate + 15` when unshielded) to open/advance/close recovery cases.
  - **P3-06 → P3-07 (admin payment queues & value-date correction):** after staff change a confirmed payment's
    `valueDate` or waive a penalty, call `recalculateLatenessInTx` for every affected `LOAN`, `EAJO`, or `SAVINGS`
    obligation; it will reverse or re-accrue penalties and clear or set savings forfeitures automatically.
  - **P3-06 → P3-09 (reversals):** `reversePayment` currently passes `skipStatusRefresh: true` to
    `recalculateLatenessInTx` so P2-07's `ONGOING` period status test continues to pass; when P3-09 implements the full
    reversal cascade (including reopening `COMPLETED` loans/e-ajo/savings and re-reserving guarantees), remove
    `skipStatusRefresh: true` so `recalculateLatenessInTx` refreshes all obligation statuses on reversal.
  - **P3-06 → P4-04 (scheduled jobs):** register `runPenaltiesJob` (`lib/jobs/penalties.job.ts`),
    `runWalletAutoApplyJob` (`lib/jobs/wallet-auto-apply.job.ts`), and `runInterestRecognitionJob`
    (`lib/jobs/interest-recognition.job.ts`); run interest recognition and due-date wallet auto-apply before daily
    penalty/forfeiture evaluation.

- **From P3-06B (recovery cases):**
  - One `RecoveryCase` per loan instalment / e-ajo period (`LOAN_INSTALMENT` | `EAJO_PERIOD`). Money moved by an execution
    is a normal `Payment` with `source = RECOVERY` (one per waterfall step) with ACTIVE allocations, plus `RecoveryFunding`
    rows (wallet, or one per savings lot of the debtor/guarantor). `closeSettledRecoveryCases` runs at the end of every
    LOAN/EAJO `recalculateLatenessInTx`, so any payment that settles the obligation closes the case as paid.
  - **P4-04:** register `runRecoveryCasesJob({ asOf })` (`lib/jobs/recovery-cases.job.ts`) daily **after** the penalty job;
    it only opens/advances cases and notifies staff, never moves money.
  - **P3-07:** recovery receipts need no queue entry (they are not receipts). A receipt in review pauses the case and is
    listed on the case screen; after a value-date correction, `recalculateLatenessInTx` also closes settled cases.
  - **P3-09:** reversing a `RECOVERY` payment must (a) for savings steps restore `Savings.currentBalance`, reopen a plan
    closed with `withdrawalKind = RECOVERY`, set `RecoveryFunding.reversedAt` (that frees the lot's principal again) and
    decide whether the lot's forfeited interest is restored; (b) for the guarantor stage, give back the guarantor's
    reservation (`reservedAmount += amount`) — `refreshEAjoParticipant` already subtracts active guarantor fundings from the
    e-ajo advance; (c) let the next job run reopen the case (`openCaseIfEligible` reopens a `CLOSED_PAID` case).
  - **P3-11:** settlement uses the same waterfall; the guide requires **OWNER approval for the guarantor stage** in
    settlement cases (`executeRecovery` currently needs `RECOVERY_EXECUTE` only). Reuse `writeOffCase` for write-offs.
  - **Write-off (OQ-19 option a):** `LoanInstalment.principalWrittenOff`/`interestWrittenOff`,
    `EAjoContributionPeriod.contributionWrittenOff` (+ `writtenOffOn`); written-off penalties are in `penaltyWaived`.
    **Every new "still owed" calculation must subtract them** (use `instalmentOutstanding` / `getLoanInstalmentOutstanding` /
    `getEAjoPeriodOutstanding`). The lateness engine feeds them to the planners as slices dated `writtenOffOn`, never as paid.
    **P3-09:** reversing a payment on a written-off instalment can make it owed again (paid falls, write-off stays);
    there is no "un-write-off" yet. **P5-01:** include the write-off columns in the instalment/period invariants.
  - **Guarantor usage record (OQ-22):** `getGuaranteeUsageRecordsQuery` (borrower, guarantor) and the case screen show when a
    guarantor's savings paid a debt, for reference/disputes only; the app does not track or collect what the borrower owes
    the guarantor. Keep that wording (`GUARANTEE_USAGE_NOTICE`) when P4-02 adds in-app notices.
  - **Wave 3 owner gate:** the owner confirmed the defaults for dual control (A-19), the wallet-withdrawal minimum (A-15)
    and `finalNoticeDays` = 7 (A-10) on 2026-12-02.
  - **P4-02:** recovery notices are emails through `deliverRecoveryNotices` (`lib/services/recovery-notifications.ts`):
    staff summary on new/ready cases, final notice to debtor (and guarantor when the guarantor stage may apply), execution
    result to debtor and guarantor. Add in-app copies; members already see notices on the loan, e-ajo and Guarantees pages.

- **From P3-07 (payment review & dual control):**
  - Review rules live in `confirmPaymentSubmission` / `rejectPaymentSubmission`: no self-review
    (`SELF_REVIEW_FORBIDDEN`), conditional status transition (`STALE_STATE` for a second reviewer), rejection reason
    ≥ 5 characters, duplicate of a **confirmed** payment blocked (same file hash, or same bank reference — compared with
    `normaliseBankReference` in `lib/domain/bank-reference.ts` — + amount + paid-on date); only the owner can override
    (`allowDuplicateOverride` + `isOwner`). Who may review what: `REVIEW_PERMISSION_BY_TARGET` /
    `assertCanReviewSubmission` (`payment-review.service.ts`); product-page confirm actions (savings plan, e-ajo group,
    loan page) still work and go through the same service rules.
  - **P3-09:** `correctPaymentValueDate` refuses the payment that started a savings plan (`FIRST_DEPOSIT_VALUE_DATE`);
    the reversal flow is the way to fix that. A reversed payment cannot be corrected. Reversals should appear in the
    Payments "Recently confirmed" tab (status `REVERSED` is already shown).
  - **P3-08 / P3-11:** the payouts overview already lists `WALLET_WITHDRAWAL` / `MEMBER_SETTLEMENT` disbursements
    (`PAYOUT_PERMISSION_BY_PURPOSE`); add their `actionHref` in `money-out-queue.service.ts` when their pages exist.
  - **P3-06B / P3-08 / P3-09:** dual control = `enforceDualControl` (active staff only). New audit codes:
    `PAYMENT.VALUE_DATE_CORRECTED`, `PAYMENT.REVIEW_SLA_BREACHED`, `SECURITY.AD_HOC_CREATION_BLOCKED`.
  - **P4-04:** register `runReviewSlaJob` (`lib/jobs/review-sla.job.ts`, takes `{ now }`, idempotent). **P4-02:** it is
    the hook for a staff reminder; receipts confirmed/rejected still send no member notification.
  - **P5-04:** legacy `Transaction` review (`transitionTransaction`) has no UI any more; staff `createTransaction` is
    refused. Setting `paymentReviewSlaHours` (48) added to `SocietySettingsMap`.
  - **Owner decisions (2026-12-02):** OQ-23 — staff may enrol members on their behalf (savings subscription,
    e-ajo application; same rules as the member's own); direct loan creation and staff-recorded payments stay refused
    (`lib/authz/ad-hoc-creation.ts`). OQ-24 — a value-date correction keeps the original journal date and the audit
    event records old date, new date and reason.

- **From P3-08 (wallet withdrawals):**
  - `WalletWithdrawal` `REQUESTED → APPROVED → PAID` (or `REJECTED` / `CANCELLED` / `FAILED`) in
    `lib/services/withdrawal.service.ts`; `REQUESTED`/`APPROVED` rows are the wallet holds (`getWalletHolds`). The
    old unchecked `requestWalletWithdrawal` in `wallet.service.ts` was removed; the generic disbursement flow refuses
    `WALLET_WITHDRAWAL` (`USE_WALLET_WITHDRAWAL_FLOW`) and legacy `Transaction` wallet withdrawals can only be rejected.
    Approval creates a `Disbursement` (`WALLET_WITHDRAWAL`, `APPROVED`) linked by `WalletWithdrawal.disbursementId`.
  - **P3-11:** implement `hasOpenSettlementCase(tx, memberId)` in `withdrawal.service.ts` (returns `false` today) so
    an open settlement case blocks requests and approvals; on opening a case, reject open withdrawals (releases holds).
  - **Recovery (P3-06B):** execution uses `availableWallet`, so held withdrawal money is never taken; open withdrawals
    are not rejected when a case opens (a member with anything overdue cannot request or get approval anyway).
  - **P3-09:** a failed transfer **after** `PAID` goes through the failed-payout path: reverse the journal entry
    `wallet-withdrawal-paid:{id}`, disbursement → `FAILED`, withdrawal back to `APPROVED` (holds again).
  - The queue is `/admin/wallet-withdrawals` (its own sidebar entry); the P3-07 payouts overview links
    `WALLET_WITHDRAWAL` disbursements there (`actionHref` in `money-out-queue.service.ts`). Reject/fail release the hold
    but do not auto-apply the released money — the daily job does (P4-04).
  - Overdue check (`findOverdueObligations`) uses the write-off-aware outstanding helpers. Owner decisions OQ-25
    (what blocks a withdrawal) and OQ-26 (₦1,000 minimum, no deadline, ageing alert after
    `walletWithdrawalAgeingAlertHours` = 48 h, dual control as the wave 3 gate) are resolved.
  - **P4-02:** no notifications yet: request received, approved, paid (with reference), rejected/failed (reason).
  - New sequence prefix `WTH` (`lockSequence(tx, 'WTH')`).

- **From P3-09 (reversals):**
  - `reversePayment` moved from `payments.service.ts` to `lib/services/reversal.service.ts` (input `{ paymentId, reason, actor }`);
    payout reversals are `reverseDisbursement` (`disbursement-reversal.service.ts`). Both need `PAYMENTS_REVERSE` + step-up in the
    action (`models/reversals/actions.ts`); the OWNER for > 30 days or > `reversalOwnerThreshold` (₦500,000, A-13/OQ-27).
  - `skipStatusRefresh` is no longer passed on reversal: statuses are re-derived. COMPLETED loans/e-ajo participants are reopened
    and released guarantees held again; trimmed loan reservations are re-grown up to consent; gaps raise `CapacityBreachAlert`
    (only when the reversal made cover worse).
  - Re-paying after a payout reversal: `resolveRepostKey(tx, base)` (`ledger.service.ts`) gives `base:2`, `base:3`… once the earlier
    entry is reversed. **Every new "post once" key for something that can be reversed and re-done must use it.**
  - Savings first deposit: `findFirstDepositConflicts` / `SavingsFirstDepositReversalError`; the only deposit returns the plan to
    `PENDING` and the next first deposit re-dates its periods. The "first lot" now ignores voided lots.
  - Not supported yet (refused): reversing savings payouts and member settlements (`DISBURSEMENT_REVERSAL_UNSUPPORTED`), deposits into
    plans being/already paid out (`SAVINGS_PLAN_PAID_OUT`), loan disbursements with any repayment/penalty/recovery (`LOAN_HAS_ACTIVITY`).
    There is no "un-write-off" (a reversed payment on a written-off instalment is owed again only for what was paid).
  - **P3-10 (done in P3-10):** suspense-matched payments (`SUSPENSE_MATCH`) reverse through the same cascade; reversing their journal
    credits `SUSPENSE_UNIDENTIFIED` back and the deposit returns to `UNMATCHED`.
  - **P3-11:** settlement payouts need their own reversal path in `reverseDisbursement`.
  - Notices go through `deliverReversalNotices` (`lib/services/reversal-notifications.ts`) after commit: member (what was reversed,
    any shortfall), guarantors whose guarantee is held again, recovery payers refunded. Since P4-02 they are outbox
    `REVERSAL_PERFORMED` notifications (in-app + email, `dedupeKey`/`memberPath` on `ReversalNotice`). Staff alerts for new
    `CapacityBreachAlert` / `ManualCorrectionTask` rows are only on `/admin/reversals` for now.
  - **P5-01:** invariants: `REVERSAL_SHORTFALL_RECEIVABLE` per member ≥ 0; a reversed payment has no `ACTIVE` allocation; each original
    payment journal has at most one reversal.
- **From P3-10 (reconciliation):**
  - `confirmPaymentSubmission` is now a wrapper around `confirmPaymentSubmissionInTx(tx, input, funding?)`. With
    `funding = { source: SUSPENSE_MATCH, unidentifiedDepositId }` the payment debits `SUSPENSE_UNIDENTIFIED` (ref
    `UNIDENTIFIED_DEPOSIT`) instead of `COOPERATIVE_CASH`; everything else (allocation, lateness, lots, e-ajo hooks) is unchanged.
    Only `reconciliation.service.ts` passes `funding`.
  - A normal receipt confirmation is refused (`MATCHES_UNIDENTIFIED_DEPOSIT`) when an unidentified deposit with the same
    normalised reference, amount and date exists (`findDepositsLikeReceipt`, `lib/services/unidentified-deposit-match.ts`).
  - **Reversal (P3-09 cascade):** reversing a `SUSPENSE_MATCH` payment reverses its journal, so the money goes back to
    `SUSPENSE_UNIDENTIFIED`, and `reversePayment` calls `onSuspenseMatchedPaymentReversed` (`reconciliation.service.ts`), which puts
    the deposit back to `UNMATCHED` so it can be assigned, matched or refunded again. Deposit-funded confirmations ignore receipts whose
    payment was reversed in the duplicate check (`findConfirmedDuplicate(..., { ignoreReversedPayments })`). A recorded refund
    (`suspense-refund:{id}`) has no reversal flow.
  - **Owner decisions (2026-12-03):** OQ-28 — strangers' mistaken transfers are settled offline; the Refund action only records
    that offline transfer (no `Disbursement`). OQ-29 — one society bank account. OQ-30 — bank charges may be posted with owner
    approval: built in the follow-up **P3-10B** (`feat/p3-10b-bank-charges`, not a guide step), see "From P3-10B" below.
  - **P4-04:** the ageing check is a query (`getAgeingUnmatchedDeposits`, setting `unidentifiedDepositAlertDays` = 7) shown on
    `/admin` and the reconciliation pages; P4-02 added the staff notice job `runUnidentifiedDepositAgeingJob` (register it daily).
  - **P5-01:** invariant: `SUSPENSE_UNIDENTIFIED` balance = sum of `UNMATCHED` deposits; each deposit has exactly one
    `suspense-deposit:{id}` entry and at most one exit (payment or refund).
  - **P5-04 / P5-05:** the export (`buildReconciliationExportCsv`) covers §4.3's daily reconciliation export; runbook for
    unidentified deposits should describe record → match/assign/refund and the reconciliation close rules.
  - New audit codes `RECONCILIATION.*`; new sequence prefix `UDP` (`lockSequence(tx, 'UDP')`; assignment also takes `SUB`
    then `PAY` inside confirmation).
- **From P3-10B (bank charges and interest, OQ-30):**
  - `BankStatementPosting` `PENDING_APPROVAL → POSTED → REVERSED` (or `REJECTED` / `CANCELLED`) in
    `lib/services/bank-statement-posting.service.ts`, actions in `models/reconciliation/bank-postings.ts`, page
    `/admin/reconciliation/bank-postings`. Staff with `RECONCILIATION_MANAGE` draft (statement extract required); only the OWNER
    approves (step-up), rejects or reverses (step-up). Charges: Dr `BANK_CHARGES_EXPENSE` / Cr `COOPERATIVE_CASH`; interest: Dr cash /
    Cr `BANK_INTEREST_INCOME` (two new `LedgerAccountType` values), dated on the statement date; keys `bank-statement-posting:{id}`
    and `bank-statement-posting-reversal:{id}`. Nothing may be dated on or before the latest `RECONCILED` statement (A-21).
  - The validation/evidence helpers of `reconciliation.service.ts` (`requireReason`, `parseAmount`, `parseDate`, `claimEvidence`,
    `bindEvidence`, …) are now exported; reuse them for other reconciliation-side forms.
  - **Notifications:** none yet; the owner sees drafts waiting only as a dashboard alert (`getPendingBankPostingAlert`). A later PR can
    add an owner notice on a new draft and a notice to the drafter on approval/rejection through the P4-02 catalogue
    (`features/notification/catalogue.ts`).
  - **Owner decisions (2026-12-03):** no accountant sign-off needed for the two new accounts; the reconciled-period rule (A-21) and
    the owner approving their own draft (audit `ownDraft`) are confirmed.
  - **P5-01:** invariants: each `POSTED`/`REVERSED` item has exactly one `bank-statement-posting:{id}` entry; a `REVERSED` item has
    exactly one reversal of it; `BANK_CHARGES_EXPENSE` / `BANK_INTEREST_INCOME` lines only come from these entries.
  - **Tests:** never mark a bank reconciliation `RECONCILED` at a recent date in a test — it closes that period for every later run
    (A-21); use a far-past random date as `tests/integration/bank-postings.test.ts` does.
  - New audit codes `RECONCILIATION.BANK_POSTING_*`; new sequence prefix `BSP`.

- **From P4-02 (notifications):**
  - **How to notify:** inside a business transaction call `enqueueNotificationsSafely(tx, input)`
    (`features/notification/notification.service.ts`; savepoint, never fails the transaction); outside one call
    `notify(input)` (never throws). Input = `{ event, recipientIds, title, message (plain text), link: { member, staff,
    account }, dedupeKey, triggeredBy }`. One row per recipient × channel; audience and default channels per event are
    in `features/notification/catalogue.ts` (MEMBER events drop staff recipients and vice versa). Staff recipients:
    `getStaffRecipientIds([permission…], tx)` (active owners + admins with the grant). Import from the module paths,
    not `@/features/notification` (some tests mock the index). `sendEmail` stays for one-off account emails and refuses
    address lists. Per-product builders: `lib/services/{payment,loan,eajo,withdrawal,profile-change,security}-notifications.ts`.
  - **P4-04:** register `runNotificationDispatchJob({ now })` (`lib/jobs/notification-dispatch.job.ts`) every few
    minutes: it sends PENDING emails left by jobs/scripts (`after()` only works inside a request) and retries FAILED
    ones (back-off 5/10/20/40 min, 5 attempts). Due reminders (`DUE_DATE_UPCOMING`) and penalty notices
    (`PENALTY_CHARGED`, ideally a daily digest) are catalogue events with no sender yet — P4-04's jobs send them.
    Also register `runUnidentifiedDepositAgeingJob({ today })` (`lib/jobs/unidentified-deposit-ageing.job.ts`) daily:
    it flags each `UNMATCHED` deposit older than `unidentifiedDepositAlertDays` once (`RECONCILIATION.DEPOSIT_AGEING_FLAGGED`)
    and sends `RECONCILIATION_MANAGE` staff one `UNIDENTIFIED_DEPOSIT_AGEING` notice per run that flags new ones.
  - **P3-10 (done here):** assigned/matched deposits notify the member through payment confirmation (`PAYMENT_CONFIRMED`);
    the ageing alert is the job above. **P3-11:** `SETTLEMENT_CASE_ACTION`
    to `SETTLEMENT_MANAGE` staff. **P4-05:** `ADMIN_BROADCAST` (one row per recipient). **P4-07:** `POLICY_UPDATE`.
  - **P4-03:** email bodies are rendered by `templates/notification-email.ts` at enqueue time and stored in `body`
    (what was sent); template editing replaces that renderer, keep values escaped.
  - **P4-06:** the unread badge is read in the dashboard layouts (`countUnreadInApp`); live refresh can poll it.
  - Notifications cascade-delete with their recipient (FK `onDelete: Cascade`); `REVIEW_SHIELD_LIFTED` is folded into
    the `PAYMENT_REJECTED` message. OQ-31 resolved (which staff events email, `ADMIN_EMAIL` retired).

- **From P3-11 (member settlement):**
  - `MemberSettlementCase` `OPEN → (AWAITING_CLAIM) → COMPUTED → APPROVED → PAYING → CLOSED` (or `CANCELLED` by the OWNER) in
    `lib/services/settlement.service.ts`, actions `models/settlements/actions.ts`, pages `/admin/settlements` (permission
    `SETTLEMENTS_MANAGE`). Opening freezes the account (sessions revoked, open wallet withdrawals rejected); only the OWNER approves
    the figures (step-up) — approval moves the money: savings → wallet (`settlement-savings:{caseId}:{savingsId}`), e-ajo before payout
    cancelled to the wallet, `applyWalletInTx` (`settlement-apply:{caseId}`), rest → `MEMBER_SETTLEMENT_PAYABLE`
    (`settlement-payable:{caseId}`); each payee's transfer posts `settlement-payout:{payeeId}` (evidence, dual control against the
    approving owner). One non-cancelled case per member (partial unique index); a closed case still blocks.
  - **Freeze helpers** (`lib/services/settlement-freeze.ts`): `assertNoSettlementCase(db, memberId, what)` is called in loan, savings and
    e-ajo entry points, approvals and payouts; **every new member-facing product or money-out flow must call it.**
    `getSettlementPenaltyStopDate` feeds the lateness planners (`penaltyStopDate`): no penalty accrues on or after the event date (A-16).
    `hasOpenSettlementCase` in `withdrawal.service.ts` is implemented. Recovery from a guarantor of a member with a case needs the OWNER.
  - `Disbursement.bankAccountId` is nullable for `MEMBER_SETTLEMENT` only (OQ-35); the payout account is on `SettlementPayee`. The generic
    disbursement flow refuses `MEMBER_SETTLEMENT` (`USE_SETTLEMENT_FLOW`); the payouts overview links them to the case page.
  - **P3-09 follow-up:** settlement payouts still cannot be reversed (`DISBURSEMENT_REVERSAL_UNSUPPORTED`). A reversal path would reverse
    `settlement-payout:{payeeId}`, set the disbursement `FAILED` and the payee back to `PENDING` (the case returns to `PAYING`).
  - **P4-02:** staff get `SETTLEMENT_CASE_ACTION` (opened, computed with no blockers, approved, closed, cancelled). No member/next-of-kin
    notices (the member is frozen; next of kin are contacted offline and logged in the contact log).
  - **P4-04:** no job. Cases stay open while a shortfall is recovered through recovery cases; the recovery job keeps running for them.
  - **P5-01:** invariants: `MEMBER_SETTLEMENT_PAYABLE` per case ≥ 0 and = net − paid payouts; a `CLOSED` case has payable 0, wallet 0, no
    active savings; no `LoanPenaltyAccrual`/`EAjoPenaltyAccrual` active on or after a non-cancelled case's `eventDate`; each `PAID` payee
    has exactly one `settlement-payout:{payeeId}` entry; active payee shares of a `PAYING`/`CLOSED` case total 100%.
  - Owner questions OQ-32 … OQ-36 (future loan interest owed in full, savings interest only to the event date, money arriving after
    approval blocks closing, nullable `bankAccountId`, payee name must match) were **confirmed by the owner on 2026-12-04**.
    New sequence prefix `SET`; audit `SETTLEMENT.*`.
  - **From P3-11 → to be added** (follow-up PRs, not owned by a wave yet; ask the owner which PR takes each):
    1. **Settlement payout reversal** (in `reverseDisbursement`, `disbursement-reversal.service.ts`): `PAYMENTS_REVERSE` + step-up,
       reverse `settlement-payout:{payeeId}` (re-pay with `resolveRepostKey`), disbursement → `FAILED`, payee → `PENDING` with a new
       disbursement on retry, case back to `PAYING` (a `CLOSED` case must reopen to `PAYING`). Refused today
       (`DISBURSEMENT_REVERSAL_UNSUPPORTED`).
    2. **Settlement notices to the member and next of kin** (P4-02 catalogue): e.g. case opened / figures approved / payee paid, by
       email to the member's address (the member cannot sign in) and to the next of kin, who has no account (a new catalogue
       channel/recipient type is needed, or a one-off `sendEmail`). Only staff get `SETTLEMENT_CASE_ACTION` today.
    3. **Money after approval (OQ-34):** a second owner approval that posts `settlement-payable:{caseId}:2` and tops up the payees.
    4. **Payee account override (OQ-36):** owner-approved, evidence-backed exception for estate/solicitor/guardian accounts.

- **From P4-03 (email templates):**
  - Catalogue emails are rendered at enqueue time from the event's assigned template → the stored `standard`
    system template → the code default (`features/notification/templates/system/defaults.ts`); any render problem
    falls back to the built-in layout (`renderNotificationEmail`). Rows record `templateId` / `templateVersionId`.
  - Account emails (application received, membership approved/rejected, member/staff account created) go through
    `sendAccountEmail({ key, … })` (`templates/template.service.ts`); the React Email components and `emails/` were
    removed (and the `react-email` packages). Don't build email HTML by hand any more.
  - **Variables:** every catalogue event gets `recipientName, title, message, actionUrl, eventLabel, inAppNotice,
    appUrl`. To give an event more, list them in `EVENT_EXTRA_VARIABLES` (`templates/variables.ts`) **and** pass
    them as `NotificationInput.variables` from its sender (unknown keys → `INVALID_TEMPLATE_VARIABLE`, the email
    falls back to the built-in layout). Mark link-with-token values `sensitive`.
  - **P4-04:** due reminders / penalty digests can add extra variables (e.g. `dueDate`, `amount`) this way.
  - **P4-05:** custom/bulk messages can reuse `renderEmailTemplate` with a general template; `sendTemplateTest`
    shows the "test to myself" pattern. **P4-07:** add a system template key (e.g. `policy-update`) to
    `SYSTEM_TEMPLATES` + its variables, or assign a template to `POLICY_UPDATE`.
  - Audit codes `NOTIFICATION_TEMPLATE.*`; sidebar entry `email-templates`.

- **From P4-04 (scheduled jobs):**
  - Scheduler = **GitHub Actions** (`.github/workflows/scheduler.yml`, owner decision 2026-12-03): daily 00:17 and
    06:47 Lagos (`set: daily`), hourly email dispatch (`set: frequent`). Repository secrets `SCHEDULER_APP_URL`,
    `CRON_SECRET`; app env `CRON_SECRET` (≥ 32 chars). Runbook `docs/operations/scheduler.md`.
  - **Adding a job:** write a pure, idempotent, catch-up-by-date function in `lib/jobs/<name>.job.ts`; if it loops over
    many rows, accept `JobBatchOptions` (`afterId`/`limit`/`memberIds`, helper `forEachInBatches` in `lib/jobs/batch.ts`)
    and return `nextCursor`; then add a `JobDefinition` to `JOBS` in `lib/jobs/registry.ts` at the right place in the
    order. Jobs that only notify use a `(since, today]` window from `lib/domain/reminders.ts` (`prepare` stores `since`).
    The owner's job page lists `JOBS` automatically.
  - **P3-11:** register any settlement job there (e.g. case ageing → `SETTLEMENT_CASE_ACTION`).
  - **P4-03 (merged):** reminder and penalty digests are plain-text `notify()` messages (`DUE_DATE_UPCOMING`, `PENALTY_CHARGED`)
    rendered through the assigned email template; extra variables (e.g. `dueDate`, `amount`) can be added later.
  - **P4-05:** a scheduled campaign is a natural job (`cadence: 'frequent'` or daily) that sends due campaigns; respect
    the per-recipient `dedupeKey`.
  - **P5-01:** jobs must stay idempotent: re-running the daily set for a date changes nothing (`force: true` re-runs).
  - **P5-02:** e2e can call the endpoint with the test secret; never expose `asOf`/`memberIds` through it.
  - `runEAjoPenaltyJob` is intentionally **not** registered (the `penalties` job covers e-ajo through the lateness engine).
  - New settings `dueReminderLeadDays` (3), `jobStaleAlertHours` (36). OQ-37 resolved (owner, 2026-12-04): one combined reminder per member per day, no reminders for daily plans, wallet auto-apply before penalties.

- **From P4-05 (custom & bulk notifications):**
  - `NotificationCampaign` (`SCHEDULED → DISPATCHING → SENT | FAILED`, or `SCHEDULED → CANCELLED`) in
    `features/notification/campaigns/{rules,audience,campaign.service}.ts`, actions `models/notifications/campaigns.ts`,
    pages `/admin/notifications/broadcasts` and `/admin/notifications/broadcasts/[id]` (`NOTIFICATIONS_MANAGE`, sidebar
    entry `broadcasts`). `Notification.campaignId` links every per-recipient row to its campaign; `ADMIN_BROADCAST`
    catalogue audience is strictly `MEMBER` (D-15: staff and inactive accounts are never included).
  - **Defined filters only:** `SPECIFIC_MEMBERS`, `APPROVED_MEMBERS`, `ACTIVE_EAJO_PARTICIPANTS` (optional group),
    `MEMBERS_WITH_DUE_OBLIGATIONS` (write-off-aware, excludes items with a receipt in review), `ALL_ACTIVE_MEMBERS`.
    Explicit confirmation (`confirmed: true`) and matching `expectedRecipientCount` are enforced on the server for
    `ALL_ACTIVE_MEMBERS`, `APPROVED_MEMBERS`, and any send with ≥ 10 recipients (`LARGE_SEND_THRESHOLD`).
  - **Send now vs Schedule:** separate actions (`sendCustomNotificationNowAction`, `scheduleCustomNotificationAction`,
    `cancelScheduledCampaignAction`). Job `scheduled-campaigns` (`lib/jobs/scheduled-campaigns.job.ts`, `cadence: 'frequent'`)
    is registered in `lib/jobs/registry.ts` right before `penalty-notices` so hourly runs dispatch due campaigns immediately
    before `notification-dispatch`. Per-recipient deduplication uses `campaign:{id}` or `campaign-event:{eventDedupeKey}`.
    A campaign stuck in `DISPATCHING` for over 30 minutes (`STALE_DISPATCH_MINUTES`) is resumed by that job.
  - **P4-07:** reuse `sendBulkMemberNotification` (`features/notification/campaigns/campaign.service.ts`) with
    `eventType: POLICY_UPDATE` and `eventDedupeKey: policy-update:<draftId>` — it uses the exact same batched,
    per-recipient, idempotent pipeline and excludes staff.
  - Audit codes `NOTIFICATION_CAMPAIGN.*`.

- **From P5-01 (financial invariants):**
  - `checkFinancialInvariants(scope?, db?)` (`lib/invariants/financial-invariants.ts`) runs read-only checks (journal balance and
    reversals, payment ↔ journal ↔ allocations, wallets, savings lots/accruals, loan and e-ajo schedules/penalties/caps/receivables,
    e-ajo payout formula/eligibility, guarantee capacity and lien, recovery notice/readiness/dual control, settlement, suspense,
    bank postings, staff records, calendar-date columns). `{ memberIds }` checks only those members; no scope = whole DB.
    `pnpm invariants:check` (`scripts/check-invariants.ts`) runs the old system checks plus these over the whole database.
  - **Tests:** use the factories in `tests/support/builders.ts` (real services: members, staff, savings, receipts, wallet top-ups,
    disbursed loans, active e-ajo groups), `tests/support/mocks.ts` (loan rate policy, profile gate, loan fee),
    `assertIsolatedTestDatabase()` (`tests/support/test-db.ts`, refuses a non-local or non-"test" DB) and, in `afterAll`,
    `expectInvariantsHold({ memberIds: fx.memberIds })`; compare `financialFingerprint(memberIds)` for replays. New money flows
    should add a case to these suites and, if they add a ledger account or table, a rule to the library.
  - **Shared test DB:** jobs in tests must pass `memberIds` (whole-DB jobs at future dates touch other suites' plans;
    `savings-workflows.test.ts` now scopes its jobs). The whole-DB check reports violations on this local test DB that come from
    older suites building rows by hand (p303 RELEASED reservation still holding 1,000; p306 loan paid amounts set directly; p306b
    payments/payouts without journals; p309 savings without lots) — test fixtures, not product bugs.
  - `applyWallet` with a target's `allocatedAmount` but no `requestedAmount` spent the whole available wallet (the actions always
    pass `requestedAmount`; tests pass it too). Owner decision 2026-12-07: cap it and confirm every member wallet payment —
    done in `fix/wallet-apply-confirmation`.
  - **P5-02 / P5-05:** run `pnpm invariants:check` against a fresh e2e DB after the browser suite, and in the launch runbook before
    and after each release/migration (read-only; exit code 1 on any violation). **P5-04:** keep the library in step with removed
    legacy models and the import workflow (run it after an import).

- **From P4-06 (near-live dashboard refresh):**
  - Visibility-aware, single-flight polling lives in `hooks/useRefreshWhenVisible.ts` + route policies in
    `features/realtime/refresh-policy.ts` (`getRefreshPolicy`, `computeNextRefreshDelay`, `RealtimeRefreshAdapter`),
    mounted exclusively inside authenticated layouts (`app/admin/layout.tsx`, `app/dashboard/[users]/layout.tsx`) via
    `components/layout/LiveRefreshController.tsx` in `Header`.
  - Live operational views poll `router.refresh()` every 15–20 s while visible and online (pauses when hidden, offline,
    while a `[role="dialog"]` is open, or after 60 min idle; backs off at 5 min and 15 min). Form/editor/archive routes
    use `badge-only` mode (polls only `getMyUnreadNotificationCountAction()` every 30 s, never refreshes the page).
  - Optimistic updates with error rollback + `role="alert"` feedback are wired in `NotificationList`,
    `SavingsDetailsClient`, `LoanDetailsClient`, and `EAjoDashboardClient`/`UploadAjoReceiptDialog`. The receipt review
    dialog in `PaymentReviewQueueClient` is **not** optimistic (owner decision 2026-12-07): it stays open with a spinner
    until the server answers and shows a refusal inside the dialog; only an accepted decision closes it and hides the
    receipt until the refreshed queue arrives.
  - Dashboard queries tightened for polling: `getAdminDashboardStats` runs concurrently and includes reviewed
    `PaymentSubmission` decisions + `pendingProfileChangesCount`; `getUserLedgerBalances` uses `groupBy`; member
    dashboard bounds `getUserTransactions(..., { limit: 5 })` and shows `getMemberRecentSubmissions(..., 5)`.
  - **P5-02 / P5-03:** ops doc `docs/operations/live-refresh.md` notes near-live (not instantaneous) semantics and the
    private-channel adapter boundary for any future realtime provider.

- **From P4-07 (policy-update notices):**
  - `PolicyUpdateDraft` (`DRAFT → SENT | DISCARDED`) in `lib/services/policy-notice.service.ts` (pure rules/escaping in
    `lib/domain/policy-notice.ts`), actions `models/notifications/policy-notices.ts`, pages `/admin/policy-updates` and
    `/admin/policy-updates/[id]` (`POLICY_NOTICES_MANAGE`, sidebar entry `policy-updates`, `badge-only` polling so edits
    are never clobbered).
  - `setLoanTermRate` and `setSavingsProductTermRates` append to the single open `DRAFT` under
    `pg_advisory_xact_lock(hashtext('policy_update_draft'))`, never auto-sending; manual edits (`editedAt`) are preserved
    when later rate changes arrive. Unsent drafts show via `PendingPolicyDraftBanner` on `/admin/loans/settings`,
    `/admin/savings`, `/admin/savings/new`, and `/admin/savings/[id]/edit`.
  - Email template: system template `'policy-update'` in `SYSTEM_TEMPLATES` (`eventType: POLICY_UPDATE`, editable in the
    P4-03 editor; `resolveEventTemplate` resolves event assignment → `'policy-update'` → `'standard'`).
  - Sending requires explicit confirmation (`confirmed: true`, `expectedRecipientCount`), atomically claims `DRAFT → SENT`,
    and dispatches 1 email + 1 in-app `POLICY_UPDATE` notification per active member via P4-05 `sendBulkMemberNotification`
    (`eventDedupeKey: policy-update:<draftId>`; staff and inactive accounts excluded), linking `PolicyUpdateDraft.campaignId`
    for per-recipient delivery status and failed-email retry (`retryPolicyUpdateEmailAction`).
  - Audit codes `POLICY_NOTICE.{DRAFTED,UPDATED,DISCARDED,TEST_SENT,SENT}`.
  - Every draft writer (rate-change append, edit, regenerate, discard, send claim) takes the same advisory lock; the send
    claim also requires the draft's `updatedAt` to equal the one the admin reviewed (`expectedUpdatedAt`), so a rate change
    that arrives while the admin is reviewing makes the send `STALE_STATE` instead of being left out of the announcement.
    A failed send returns the draft to `DRAFT`; re-sending is safe (rows are unique per dedupe key × recipient × channel).
  - **Tests:** suites that touch the single open draft (`rate-policies`, `policy-notices`) take
    `acquireSuiteLock('policy-update-drafts')` (`tests/support/suite-lock.ts`) so they never run at the same time.

- **From P5-04 (schema cleanup & import):**
  - Removed from the schema: `Transaction` (+ its three enums), single-user `EAjo`, `AjoFeeConfig`, `LoanSettings`,
    `Membership.tier`/`MembershipTier`, the free-text guarantor/bank columns of `EAjoMember`. Migration
    `p5_04_remove_legacy_models` **moves** the tables into the `legacy_archive` PostgreSQL schema (and copies dropped
    column values there); nothing reads it. Also removed: `createTransaction`/`transitionTransaction`,
    `createLoanForMemberAction` and `lib/authz/ad-hoc-creation.ts` (the refused ad-hoc paths no longer exist; the audit
    code `SECURITY.AD_HOC_CREATION_BLOCKED` stays for old events), `getLoanSettingsAction`/`updateLoanSettingsAction`,
    `getEarningRecords`/`getEAjoRecordsCount`, `TierInfo`, `WalletLedgerSummary`, `TransactionHistoryList`, the
    `/api/receipts/[filename]` route and `scratch/transaction-integration.ts`. The member-approval email no longer has a
    `tier` variable (a stored template still using `{{tier}}` renders it empty).
  - Replacements: `getUserLedgerBalances` returns the journal wallet only; `getMemberRecentMoneyActivity` (payments without
    a receipt + payouts) replaces `getUserTransactions`; `getMemberEAjoParticipations` (`EAjoMember`) feeds the dashboard
    card; the admin dashboard counts `EAjoGroup`s and lists recent paid `Disbursement`s.
  - Import: `lib/services/member-import.service.ts` (`planMemberImport`, `applyMemberImport`, `reconcileImport`,
    `sendImportActivationEmails`), pure rules `lib/domain/member-import.ts`, CSV reader `lib/import/csv.ts` (no package),
    CLIs `scripts/import-members.ts`, `scripts/reconcile-ledger.ts`. Tables `ImportBatch`, `ImportedRecord` (unique
    `[sourceSystem, sourceKind, sourceRowId]`). Opening balances: key `opening-balance:{source}:{row}`, `sourceType`
    `OPENING_BALANCE`, Dr `OPENING_BALANCE_EQUITY` / Cr member wallet. Audit `IMPORT.*`. **OQ-38 open, deferred until after all waves, before go-live** (only members +
    wallet balances; no opening cash entry yet).
  - **P5-01 library:** add a rule when OQ-38 is decided (e.g. `OPENING_BALANCE` entries only touch
    `OPENING_BALANCE_EQUITY` and member wallets; each `ImportedRecord` points at an existing row).
  - **P5-02:** seed (`pnpm db:seed`) is safe for e2e databases; it prints set-password links instead of using passwords.
  - **P5-03:** no legacy query remains to tune; dashboard money activity is bounded (`limit`, default 20).
  - **P5-05:** add `pnpm reconcile:ledger` and `pnpm invariants:check` to the release checklist and CI (no CI workflow
    exists yet; `.github/workflows/scheduler.yml` is the only workflow); the restore drill is in
    `docs/operations/backup-restore.md`; `DROP SCHEMA legacy_archive` after launch is an owner decision.

- **From P5-02 (browser E2E tests):**
  - Playwright config `playwright.config.ts` (`pnpm test:e2e`, Chromium, 1 worker, Africa/Lagos) runs a local in-memory
    mock server (`e2e/support/mock-providers.ts` on `127.0.0.1:4010`) alongside `next start -p 3000`: Cloudinary SDK
    uses `CLOUDINARY_URL=...&upload_prefix=http://127.0.0.1:4010/cloudinary` and Resend SDK uses
    `RESEND_BASE_URL=http://127.0.0.1:4010/resend`, so zero production code mocks are needed; Paystack uses its existing
    deterministic mock (`PAYSTACK_SECRET_KEY` unset). Test-DB lookups in specs also route through `/__e2e/db` on that
    `tsx` server (guarded by `assertIsolatedTestDatabase()`).
  - Idempotent, service-backed fixture seed `e2e/seed.ts` (`pnpm e2e:seed`, called by `e2e/global-setup.ts`) creates
    isolated test staff (D-15, single OWNER) and member accounts with real domain-service balances so
    `pnpm invariants:check` and `pnpm reconcile:ledger` hold with 0 violations before and after the full 20-test suite.
  - Specs cover registration with skipped steps + pending-member gate + email set-password, profile completion + bank
    resolution + profile-change approval/rejection, savings subscription + D-08 first deposit + schedule, receipt
    rejection/re-upload + MFA step-up reversal + unidentified deposit assignment, loan guarantor decline + PDF evidence
    authz + smaller-amount re-consent + dual-control disbursement + past value-date receipt + under-review shield + early
    wallet settlement, e-ajo slot 1 early-slot payout, partial wallet allocation confirmation + dual-control withdrawal,
    overdue cron recovery waterfall + full member settlement case, staff MFA enrolment + 5-failure lockout + policy-update
    draft broadcast + scheduled reminder cancellation, and permission denial across all 32 `AdminPermission` values.
  - CI job `browser-e2e` added to `.github/workflows/ci.yml` (fresh Postgres 16 -> migrate -> build -> Playwright ->
    `pnpm invariants:check`). Live Cloudinary, Resend, and Paystack credentials still require staging/manual verification
    in P5-05.

- **From P5-03 (query performance):**
  - **Every new paged list** uses `normalisePage` / `pageMeta` / `pickSortField` from `lib/domain/pagination.ts` and ends
    its `orderBy` with `{ id: <same direction> }`; date filters on timestamps use `instantRangeFilter` (date-only = Lagos day,
    "to" inclusive). Server-paged admin pages put `?status=&q=&page=` in the URL and use `components/molecules/LinkPager.tsx`.
  - `getAllLoansQuery(params)` and `getAllUserSavings(params)` now return `{ items, meta, … }` (one page), not arrays.
    Removed unused whole-table queries: `getMembersLastMonth`, `getPendingApprovals`, `getPendingEAjoApplications`, admin
    `getAllMembers`, `getJournalEntries`.
  - Dashboard "latest decisions" and "recently confirmed" filter `confirmedAt IS NOT NULL` so the new `confirmedAt` index
    serves them — keep that filter. Rejection must keep setting `confirmedAt`.
  - **P5-02:** e2e for `/admin/loans` and `/admin/savings` should use the URL filters (search submits on Enter).
  - **P5-05:** add re-running `scripts/perf/query-plans.sql` on a production-sized restore after schema migrations to the
    release checklist (`docs/operations/performance.md`). Offset paging of the audit log grows with depth (page 200 ≈ 8 ms
    at 500k events); keyset paging is the next step if it reaches millions of rows.

- **From P5-05 (launch readiness):**
  - Launch gate and sign-offs: `docs/operations/release-checklist.md` (accountant, Appendix B review, counsel on bye-laws,
    privacy/terms, OQ-38, PITR plan OQ-43, restore drill, security findings F-01/F-04/F-05). Production DB is **Prisma
    Postgres** (owner, 2026-12-09); no external error tracker (owner: in-app health only).
  - **Monitoring:** `recordOpsSignal(kind, details)` (`lib/services/ops-signals.service.ts`) writes an `OPS.*` audit event
    **outside** the caller's transaction (survives its rollback), details allow-listed (codes, purpose, counts only).
    Wired: `assertBalancedForPosting` in `ledger.service.ts` (post and reverse), Cloudinary upload failures
    (`uploadStoredFile`) and download failures (`deliverStoredFile`). New monitored conditions: add a kind there, a count
    in `getSystemHealth` and a rule in `lib/domain/system-health.ts` (pure, unit-tested; messages never carry personal
    data). The dashboard alert skips jobs/email (the P4-04 `SchedulerAlert` shows those) and skips the scheduler queries.
  - **Environment:** every new production variable goes into `lib/config/env-inventory.ts` and
    `docs/operations/environment.md`; `pnpm env:check [--file f]` prints names only. `PAYSTACK_SECRET_KEY` is required
    in production (unset ⇒ mock resolver accepts made-up accounts, F-02).
  - **Build:** `scripts/build-migrate.mjs` runs `prisma migrate deploy` unless `SKIP_BUILD_MIGRATIONS=1` (then it only
    checks `migrate status`); `.github/workflows/migrate-production.yml` (manual, `production` environment) applies
    migrations separately. Never run `invariants:check`/`reconcile:ledger` against production in GitHub Actions (their
    output can name members, F-08). Security headers: `lib/config/security-headers.ts` (no CSP yet, F-07).
  - Staff views of member files and consent evidence are audited as `SECURITY.STAFF_MEMBER_FILE_VIEWED` (READ class).
  - Follow-ups (not owned by a wave; ask the owner): privacy/terms pages (F-04),
    consent-evidence upload failure (F-05), hashed email in sign-in failure audit rows (F-03), CSP (F-07),
    `BANK_PROVIDER_MODE` for e2e (F-02), retention purge job once periods are decided (`data-protection.md`).

- **From `fix/account-security-controls` (OQ-42 / F-01, follow-up, not a guide step):**
  - "Account security" panel (`components/admin/AccountSecurityPanel.tsx`) on the member page and on the owner-only
    staff page `/admin/settings/staff/<id>` (linked as "Security" from the staff list): reset MFA, unlock, deactivate,
    reactivate, OWNER-only "sign out everywhere". Rules in `lib/domain/account-security.ts` (members: OWNER or
    `MEMBERS_APPROVE`; staff: OWNER; never your own account; never deactivate the owner), applied by
    `performAccountSecurityOperation` (`lib/services/account-security.service.ts`, one transaction under `lockMembers`,
    state re-checked) through `performAccountSecurityAction` (`models/auth/accountSecurityActions.ts`, step-up).
    Reason 10–500 characters, stored in the audit metadata. New audit codes `AUTH.ACCOUNT_UNLOCKED`,
    `AUTH.SIGNED_OUT_BY_OWNER` (AUTH class).
  - The older actions `resetMfaAction`, `unlockUserAccountAction`, `deactivateUserAction`, `reactivateUserAction` stay
    (no UI calls them); deactivate/reactivate now apply the same staff rules, and reactivation audits the real actor.
    New account screens should use the panel's service, not those actions.
  - Every action notifies the user through `notifySecurityEvent` (`MFA_RESET`, `ACCOUNT_UNLOCKED`, `MEMBER_DEACTIVATED`,
    `MEMBER_REACTIVATED`, and the new `SIGNED_OUT_EVERYWHERE` event, in-app + email; migration
    `20261210114645_account_security_signed_out_notice`).

### Status

`Done` = merged into `dev`. Only a step's own PR edits its row.

| Step | Status | Notes |
|---|---|---|
| P3-03 | Done | Savings lots/accruals, jobs in `lib/jobs/`, see hand-over notes |
| P3-04 | Done | Loan workflow in `lib/services/loans.service.ts` (+ `loan-capacity.service.ts`, `lib/domain/loan-workflow.ts`, `lib/jobs/loan-offers.job.ts`); OQ-13 … OQ-15 open |
| P3-05 | Done | E-ajo slots/payouts; see hand-over notes "P3-05 → …" |
| P3-06 | Done | Wallet application (`applyWallet`), value-date lateness engine (`recalculateLateness` in `lib/domain/lateness.ts` & `lib/services/lateness.service.ts`), jobs in `lib/jobs/{penalties,wallet-auto-apply,interest-recognition}.job.ts`; see hand-over notes |
| P4-01 | Done | Resend provider migration, signed delivery webhook, stable idempotency, domain runbook |
| P3-06B | Done | Recovery cases (`lib/services/recovery.service.ts`, `recovery-obligation.service.ts`, `lib/domain/recovery.ts`, job `lib/jobs/recovery-cases.job.ts`, `/admin/recovery`); OWNER write-off (OQ-19 a); OQ-19 … OQ-22 resolved; see hand-over notes |
| P3-07 | Done | Unified receipt queue `/admin/verification` (`lib/services/payment-review.service.ts`), payouts overview `/admin/disbursements` (`money-out-queue.service.ts`), value-date correction (`payment-value-date.service.ts`), review-SLA job, staff on-behalf enrolment allowed but direct loans and staff-recorded payments refused (OQ-23), value-date audit (OQ-24); see hand-over notes |
| P3-08 | Done | Wallet withdrawals in `lib/services/withdrawal.service.ts`, member `/dashboard/<id>/wallet`, admin `/admin/wallet-withdrawals` (ageing alert); OQ-25, OQ-26 resolved; see hand-over notes |
| P3-09 | Done | Reversal cascade `lib/services/reversal.service.ts`, payout reversals `disbursement-reversal.service.ts`, `/admin/reversals` (capacity alerts, OWNER correction tasks); A-13 owner threshold ₦500,000 / 30 days, owner acts alone (OQ-27); see hand-over notes |
| P3-10 | Done | Unidentified deposits (`lib/services/reconciliation.service.ts`, `/admin/reconciliation/unidentified`) assigned/matched as `SUSPENSE_MATCH` payments funded from suspense via `confirmPaymentSubmissionInTx` (reversal returns the deposit to `UNMATCHED`), offline refunds recorded on the deposit (OQ-28); bank reconciliation per statement date with ticks (`/admin/reconciliation`), CSV export `/api/admin/reconciliation/export`; OQ-28, OQ-29 resolved; bank charges (OQ-30) in a follow-up PR; see hand-over notes |
| P4-02 | Done | Recipient-specific outbox + in-app notifications (`features/notification/notification.service.ts`, `catalogue.ts`, `channels/in-app.channel.ts`), bell/unread badge and `/admin/notifications`, `/dashboard/<id>/notifications`; catalogue wired into payments, profile changes, loans/guarantees, e-ajo, withdrawals, savings, recovery, security; OQ-31 resolved; see hand-over notes |
| P3-11 | Done | Member settlement cases (`lib/services/settlement.service.ts`, `settlement-freeze.ts`, `lib/domain/settlement.ts`, `/admin/settlements`): freeze on opening, penalties stop at the event date (A-16), OWNER-approved waterfall, verified payees by percentage, evidence-backed payouts with dual control; OQ-32 … OQ-36 resolved; payout reversal and member/next-of-kin notices still to be added; see hand-over notes |
| P4-03 | Done | Email-template block editor (owner: block editor, no Tiptap) at `/admin/notifications/templates` (`NOTIFICATIONS_MANAGE`): revisions, per-event assignment, system templates (standard + account emails), sample-data preview and test send; see hand-over notes |
| P4-04 | Done | Registry/runner `lib/jobs/registry.ts` (`JobRun`/`JobLease`, cursors, leases, 3 attempts), endpoint `POST /api/cron/run` (`CRON_SECRET`), GitHub Actions scheduler (owner decision), new jobs `due-reminders`/`penalty-notices`, owner view `/admin/settings/jobs` + dashboard alert; OQ-37 resolved; see hand-over notes |
| P4-05 | Done | Controlled custom & bulk notifications (`features/notification/campaigns/*`, `NotificationCampaign`, `/admin/notifications/broadcasts`, `NOTIFICATIONS_MANAGE`): 5 defined member filters, preview + large-send confirmation, separate send-now vs schedule + cancellation, `scheduled-campaigns` job, per-recipient delivery tracking/retry, `sendBulkMemberNotification` hook for P4-07; see hand-over notes |
| P4-06 | Done | Near-live visibility-aware polling (`hooks/useRefreshWhenVisible.ts`, `features/realtime/refresh-policy.ts`, `LiveRefreshController`), badge-only polling on form/archive pages, optimistic updates with error rollback in queues/notifications/receipt uploads, tightened dashboard queries, ops doc `docs/operations/live-refresh.md`; see hand-over notes |
| P5-01 | Done | Financial-invariant library `lib/invariants/financial-invariants.ts` (`checkFinancialInvariants`, scoped by `memberIds` or whole DB), `pnpm invariants:check`, suites in `tests/integration/{ledger,wallet,savings,loans,eajo,guarantees,members,recovery,property}/` (`pnpm test:invariants`), builders/mocks/DB guard in `tests/support/`; see hand-over notes |
| P4-07 | Done | Policy-update drafts & announcements (`lib/services/policy-notice.service.ts`, `lib/domain/policy-notice.ts`, `/admin/policy-updates`, `POLICY_NOTICES_MANAGE`), `policy-update` system email template (P4-03 editable), pending-draft banners on loan/savings rate pages, sends via P4-05 bulk pipeline with per-recipient retry; see hand-over notes |
| P5-04 | Done | Legacy `Transaction`/`EAjo`/`AjoFeeConfig`/`LoanSettings`/tier removed by forward migration (tables moved to `legacy_archive`, OQ-09 resolved); dashboard/admin stats read the new models; safe seed (staff without passwords, settings, rates, example plan and e-ajo group); CSV member import with dry run, OWNER approval hash, `ImportedRecord` idempotency and wallet opening balances to `OPENING_BALANCE_EQUITY` (`pnpm import:members`), `pnpm reconcile:ledger`, runbooks `member-import.md`/`backup-restore.md`; OQ-38 open; see hand-over notes |
| P5-02 | Done | Playwright browser E2E suite (`playwright.config.ts`, `e2e/seed.ts`, 10 spec files / 20 journeys, local mock Cloudinary & Resend server `e2e/support/mock-providers.ts`), `browser-e2e` CI job in `.github/workflows/ci.yml` + post-E2E `pnpm invariants:check`; see hand-over notes |
| P5-03 | Done | Shared paging rules `lib/domain/pagination.ts` (clamped page/size, allow-listed sort, id tie-breaker, Lagos-day date ranges); admin loans and savings plans paged/filtered in the database (`LinkPager`); stable order on members, audit, receipts, reversals, withdrawals, campaigns, drafts; review-queue N+1 removed; 6 indexes verified with `EXPLAIN ANALYZE` (`p5_03_query_indexes`); synthetic volume + plans + pgbench polling scripts in `scripts/perf/`, results in `docs/operations/performance.md`; see hand-over notes |
| P5-05 | Done | Runbooks in `docs/operations/` (release checklist with launch gate and sign-offs, deployment, environment, backup/restore for Prisma Postgres, scheduled jobs, payment reconciliation, money runbooks, incident response, security review, data protection); owner System health page `/admin/settings/health` + dashboard alert (`lib/services/system-health.service.ts`, `OPS.*` signals for refused unbalanced postings and Cloudinary failures, repeated rejections, sign-in anomalies, production env check); `pnpm env:check`, `pnpm db:migrate:status`, optional separate migration workflow, security headers, staff file-view access logging; OQ-42, OQ-43 open; see hand-over notes |

## Stack and conventions

- Next.js 16 App Router (has breaking changes — see `AGENTS.md`), React 19, TypeScript,
  Prisma 7 with `@prisma/adapter-pg` (client generated to `generated/prisma`), PostgreSQL,
  Auth.js v5 credentials, Zod 4, Cloudinary, Tailwind 4 + shadcn-style components, pnpm.
- Server actions live in `models/<domain>/*.ts` (`'use server'`: export **only async functions**
  and types). Services in `lib/services/`, pure rules in `lib/domain/` (unit-test these).
- **Authorisation:** every action calls a guard from `lib/authz/guards.ts`
  (`requireMemberSession`, `requireAnyPermission([...])`, `requireMemberOrStaffWithPermission`,
  `requireOwner`). Never trust ids/roles/amounts/status from the browser. Staff (`OWNER`/`ADMIN`)
  are never members (D-15) — use `assertTargetUserIsMember`.
- **Concurrency:** read-then-write on a member's state runs in `prisma.$transaction` and first
  calls `lockMembers(tx, [memberId, ...])`; status changes use `transition()` from
  `lib/db/concurrency.ts` (conditional `updateMany`, throws `STALE_STATE`).
- **Audit:** `recordAuditEvent({...}, tx)` inside the same transaction; add specific action codes
  to `AuditAction` in `lib/services/audit.service.ts`; no emails/full account numbers in metadata.
- **Errors:** throw `AppError(code, safeMessage)`; catch with `toActionErrorResult` and return an
  **inline object literal** `{ success: false, error, code, fieldErrors, correlationId }` (a shared
  helper returning the whole object breaks TypeScript's union normalisation at call sites).
- **MFA and step-up (P1-07):** guards reject a session whose user has MFA enabled until it passed
  the challenge (`MFA_CHALLENGE_REQUIRED`); only `verifyMfaChallengeAction` passes
  `{ allowMfaPending: true }`. Sensitive actions call `requireStepUp(actor)` from
  `lib/authz/step-up.ts` (throws `STEP_UP_REQUIRED`); in the UI wrap the call with
  `useStepUp().withStepUp(...)` from `components/auth/StepUpDialog.tsx` and render `stepUpDialog`.
  **Upcoming PRs must add step-up** to: wallet-withdrawal request/approval (P3-08), payment
  reversal (P3-09), recovery execution (P3-06B), password change and MFA disable when built.
- **Money:** `Prisma.Decimal` only; calendar days are `@db.Date` in Africa/Lagos.
- **Privacy:** mask account numbers in list views (`maskAccountNumber`, `toRedactedProfileChange`
  in `lib/domain/profile-change.ts`).
- Migrations: write SQL by hand or with
  `pnpm prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`
  against a database that is at the latest migration; never reset a shared database.

## Local setup (cloud container or fresh machine)

```bash
pnpm install                                    # runs prisma generate
service postgresql start                        # Postgres 16 is preinstalled in Claude cloud containers
su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres';\" -c 'CREATE DATABASE crystal_kairos_test;'"
```

Create `.env` (git-ignored) from `.env.test.example` and add dummy values for
`RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `NEXT_PUBLIC_APP_URL`,
`MFA_ENCRYPTION_KEY` (`openssl rand -base64 32`) and `CRON_SECRET` (≥ 32 characters, P4-04) — modules read these at import time. Leave
`PAYSTACK_SECRET_KEY` unset to use the deterministic mock bank resolver.

```bash
pnpm prisma migrate deploy
# Several integration suites expect an existing OWNER user:
PGPASSWORD=postgres psql -h localhost -U postgres crystal_kairos_test -c "INSERT INTO users (id,email,username,name,role,\"mfaEnabled\",\"updatedAt\") VALUES ('00000000-0000-4000-8000-000000000001','owner@example.test','test-owner','Test Owner','OWNER',true,now()) ON CONFLICT DO NOTHING;"
```

Checks: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm exec next build`. Production environment check: `pnpm env:check` (P5-05).

Testing notes:
- Tests mock the Auth.js session. A mocked session **without** `sid` is accepted only when
  `NODE_ENV=test` (treated as MFA-verified, never stepped-up). To test step-up or the MFA challenge,
  create a `UserSession` row and put its id in the mock as `sid` (see
  `tests/integration/mfa-session-enforcement.test.ts`).
- TOTP codes are single-use per time step: in a test, use codes from different steps
  (`generateSync({ secret, epoch: now + 30 * k })`).
- To run the app locally (`pnpm exec next build && pnpm exec next start`), serve on the port in
  `NEXTAUTH_URL` (3000 in `.env.test.example`): Auth.js builds proxy redirect URLs from it.

## Known issues (pre-existing, not yet fixed)

- `pnpm typecheck`: 3 errors for `@/public/*.png` imports (no `next-env.d.ts` until a Next build/dev run).
- `pnpm lint`: ~200 pre-existing errors (mostly `no-explicit-any`). Don't add new ones in touched files.
- `tests/integration/member-lifecycle.test.ts` › invariant check can fail under a full parallel run: it checks the
  whole DB while `guarantees.test.ts` deliberately holds an ADMIN with savings until its `afterAll` (passes alone).
- `tests/integration/guarantees.test.ts` flaked once under a full parallel run (passes alone).
- `tests/integration/rate-policies.test.ts` › loan term rates flaked once under a full parallel run (passes alone).
- The local test database is never cleaned between runs. As it grows (hundreds of members), tests that run
  whole-database jobs slow down: `wallet-and-lateness.test.ts` › C8 review shield and `savings-workflows.test.ts` ›
  C5 regular forfeiture then time out, and the invariant check in `member-lifecycle.test.ts` can fail. Before
  concluding a change broke them, recreate the test database (`DROP`/`CREATE DATABASE`, `pnpm prisma migrate deploy`,
  insert the OWNER row above): on a fresh database the full suite passes (399/399 on 2026-11-30).
- Guarantor/borrower consent evidence (`lib/services/guarantor-evidence.service.ts`): if the Cloudinary upload
  fails, the consent is still recorded with placeholder `mock-cloudinary-…` evidence instead of failing. Needs a
  decision before launch (fail the decision, or retry the upload later); not owned by any wave yet.
- `tests/integration/reversal.test.ts` leaves its extra OWNER users behind (journal entries reference them), so on a
  database where it has run, `member-lifecycle.test.ts` › invariant check fails ("Multiple OWNER accounts"). Recreate the
  test database before trusting that check.
- `revokeAllSessionsAction` also revokes the current session (it bumps `sessionVersion`), although the
  security page says "all other sessions".
