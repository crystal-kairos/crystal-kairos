# Open Questions and Decision Log

This document records architectural, financial, and policy open questions arising from the Crystal Kairos Revision 2 specification and data modeling. Items requiring signoff by the cooperative owner or accountant are tracked here with their current implementation assumptions.

---

## 1. Accounting & Statutory Reporting

### OQ-01: Final Chart of Accounts Sign-off
- **Context:** §2.12 defines an operational double-entry ledger with 22 `LedgerAccountType` enum values (e.g., `COOPERATIVE_CASH`, `MEMBER_WALLET_LIABILITY`, `SAVINGS_PRINCIPAL_LIABILITY`, `LOAN_RECEIVABLE_PRINCIPAL`, etc.).
- **Question:** Does the cooperative's chartered accountant approve this exact chart of accounts for operational tracking, or should specific sub-accounts (e.g., separating bank accounts by commercial institution or distinguishing member equity) be introduced?
- **Current Assumption (A-24, D-17):** Implement the 22 ledger accounts as defined in §2.12. Each journal line includes `accountRefType` and `accountRefId` for granular reconciliation.
- **Action Required:** Sign-off by cooperative accountant before PR P2-02 completion.
- **Resolved:** The owner confirmed the accountant approved the chart of accounts and the Appendix C worked examples (golden fixtures) as specified.

### OQ-02: Timing of Monthly Savings Interest Recognition
- **Context:** §2.5 specifies monthly accrual of linear savings interest in the ledger: `accruedToDate(lot, d) = lotInterest * min(1, max(0, d - lot.valueDate) / eligibleDays)`.
- **Question:** Should monthly accrual execute at 23:59:59 Africa/Lagos on the last calendar day of the month, or at 00:01:00 on the 1st of the following month?
- **Current Assumption (A-07):** Scheduled job runs on the last calendar day of each month (Africa/Lagos) with `accrualDate` set to that calendar day (`@db.Date`).
- **Action Required:** Confirmation by cooperative accountant.

---

## 2. Lending & Guarantee Policies

### OQ-03: Loan Application Fee Refundability
- **Context:** §1.9 & §2.9 state an admin-configured loan application fee may be assessed when a member applies.
- **Question:** If an admin rejects the loan application, or if the borrower declines the approved offer / re-consent fails, is the application fee refunded to the member's wallet or forfeited as cooperative fee income?
- **Current Assumption (A-14):** Application fee covers underwriting costs and is non-refundable fee income (`FEE_INCOME`), regardless of loan disposition.
- **P3-04 implementation:** a *paid* fee is kept when the application is rejected, withdrawn, declined or expires; an *unpaid* fee assessment is marked `WAIVED` (it was never income, and it stops being a debt once the application ends).
- **Action Required:** Confirmation by cooperative owner.

### OQ-04: Partial Early Loan Settlement
- **Context:** §2.11 defines early settlement of the whole loan (settlement quote = remaining principal + remaining interest + unpaid assessed penalties; no rebate under D-11).
- **Question:** Can a member make an unprompted partial bullet repayment outside scheduled monthly instalments that reduces remaining principal earlier?
- **Current Assumption (A-23):** Members can advance-pay future scheduled instalments (principal + interest) in chronological order; ad-hoc principal reduction with amortization recalculation is out of scope for this build.
- **Action Required:** Confirmation by cooperative owner.

### OQ-05: Own-Savings Lien Mode Evolution
- **Context:** §2.1 (D-02, A-04) states that while any loan is active or in recovery, 100% of the borrower's savings principal is locked (`FULL` lien mode).
- **Question:** Will the cooperative transition to `REQUIRED_PORTION` (`exposure / 2`) in the next release, and should the database model support the switch via a system setting?
- **Current Assumption (A-04):** The lock is computed at query time from loan states and governed by the `SocietySetting` key `ownSavingsLienMode = "FULL"`. No column on `Savings` stores a static lock boolean.
- **Action Required:** Review during testing iteration.

---

## 3. E-Ajo Contributions & Payouts

### OQ-06: E-Ajo Slot Assignment & Multi-Member Slots
- **Context:** §1.5 and §2.8 allow multiple participants to select the same slot unless `maxMembersPerSlot` is set.
- **Question:** If 5 members choose slot 1 (month 1 payout), the cooperative advances funds for all 5 simultaneously. Does the cooperative enforce a default maximum capacity per slot per group, or is it strictly at the admin's discretion?
- **Current Assumption (A-09):** `EAjoGroup.maxMembersPerSlot` is nullable (null = unlimited). The admin dashboard displays the monthly funding cash requirement (`Σ netPayout - Σ contributions`) to prevent liquidity crunches.
- **Action Required:** Confirmation by cooperative owner.

### OQ-07: Cancellation of Participant Prior to Payout
- **Context:** §2.8 rule 7 notes that if an admin cancels a participant before their payout month, confirmed contributions are credited to their wallet without early-slot penalty.
- **Question:** Can the member themselves voluntarily withdraw from an active E-Ajo group before payout, or does voluntary exit require admin approval?
- **Current Assumption (A-09):** Voluntary cancellation requires an admin action (`EAJO_MANAGE`) to prevent group destabilization.
- **Action Required:** Confirmation by cooperative owner.

### OQ-16: Base of an e-ajo `PERCENT_OF_PRINCIPAL` late-penalty cap (P3-05)
- **Context:** §2.3 reuses the loan cap fields for e-ajo ("the same as for loans"), but an e-ajo participant has no "amount borrowed".
- **Question:** What is the base of a percentage cap for e-ajo late penalties?
- **Decision (owner, 2026-11-16):** the participant's total scheduled contributions `c × N` (e.g. 10% of ₦120,000 = ₦12,000 per participant per group). Implemented as `capBase` in `lib/services/eajo.service.ts` → `accrueEAjoPenaltiesForParticipant`. Fixed-amount caps are unaffected.
- **Status:** Resolved.

### OQ-17: What counts as "settled" for payout eligibility (P3-05)
- **Context:** §2.8 rule 4 / A-09: a payout is eligible "when the participant's contribution for month s is settled and no earlier contribution is overdue". A-09 lists "is netting overdue amounts from payout preferred to blocking?" as something to observe in testing; no later guide step decides it.
- **Decision (owner, 2026-11-16: follow the guide; no later step changes it):** only contributions count. From the payout month's due date, the contributions for months 1..s must be paid with confirmed money (a receipt still in review does not count, §1.2). Unpaid late penalties do **not** block the payout and are **not** deducted from it; they stay owed on their periods and are collected first from the member's next payment (penalty-first allocation) or through recovery (P3-06B). See `evaluateEAjoPayoutEligibility` in `lib/domain/eajo-payout.ts`.
- **Status:** Resolved. Netting stays a candidate for the next iteration if testing shows members prefer it.

### OQ-18: Cancelling a participant who owes late penalties (P3-05)
- **Context:** §2.8 rule 7 says a participant cancelled before payout gets their confirmed contributions back in the wallet with no early-slot penalty, but is silent on late penalties already assessed and unpaid.
- **Decision (owner, 2026-11-16):** cancellation is blocked while late fees are unpaid. The admin sees a popup saying the member can't leave until the fees are paid, with a button to deduct the fees from the member's contributions instead: the fees are then marked paid (oldest month first), the rest of the contributions is refunded to the wallet and the participant is cancelled. If the contributions are less than the fees, deduction is refused. Journal: Dr `EAJO_CONTRIBUTION_LIABILITY` (held) / Cr `EAJO_PENALTY_RECEIVABLE` (fees) + Cr `MEMBER_WALLET_LIABILITY` (remainder). See `cancelEAjoParticipant(..., { deductPenalties })`.
- **Status:** Resolved.

---

## 4. Identity, Profile & Governance

### OQ-08: Authority for Overriding Duplicate Phone or Bank Account
- **Context:** §1.1 and A-22 require phone numbers and active member bank accounts to be unique across members, with an override path for legitimate shared accounts (e.g. spouses).
- **Question:** Can administrators with `MEMBERS_CREATE` / `MEMBERS_APPROVE` execute this override with a recorded reason, or is it strictly reserved for the `OWNER`?
- **Current Assumption (A-22):** Only the `OWNER` role may override a duplicate phone or bank conflict; the override reason is logged in `AuditEvent`.
- **Action Required:** Confirmation by cooperative owner.

### OQ-09: Re-baseline of Database Migrations vs Forward Migrations
- **Context:** The application is currently in development with no live production members. The current schema contains legacy models (`EAjo`, `AjoFeeConfig`, `Transaction`, `LoanSettings`), missing foreign keys, `onDelete: Cascade` on financial entities, and missing `@db.Date` / `@db.Decimal(15,2)` types.
- **Question:** Should PR P2-01 perform a deliberate re-baseline of the database schema (clean migration baseline) or generate a chain of cumulative ALTER TABLE migrations?
- **Current Assumption (A-24):** Perform one clean, deliberate re-baseline migration in PR P2-01 after P2-00 approval, resetting development databases cleanly.
- **Resolved (owner, 2026-12-07, wave 7 gate): forward migrations.** No re-baseline was ever done; P5-04 removes the
  legacy models with forward migrations and moves their tables into the `legacy_archive` schema instead of dropping
  data (`docs/decisions/schema-design.md` §3.12 and §6).

### OQ-10: Step-up credential for users with MFA enabled
- **Context:** P1-07 says step-up demands "a recent (≤ 10 minutes) password or MFA confirmation", and that for members with MFA enabled, MFA is "required as a step-up before a wallet withdrawal request and a bank-detail change request".
- **Question:** For a user who has MFA enabled, should a password alone ever satisfy step-up?
- **Current implementation (conservative):** A user with MFA enabled steps up with an MFA code (TOTP or backup code) only; a user without MFA steps up with their password. Step-up lasts 10 minutes on the session where it was given and never counts as passing the MFA login challenge (`UserSession.stepUpAt` is separate from `mfaVerifiedAt`). Five failed challenge/step-up attempts revoke the session.
- **Action Required:** Owner confirmation; changing it is a one-line rule in `lib/authz/step-up.ts` (`confirmStepUp`).

---

## 5. Savings workflows (P3-03)

### OQ-11: Savings payout permission and value-date corrections
- **Context:** P3-03 first used the general `SAVINGS_MANAGE` permission to approve and pay savings withdrawals.
- **Resolved (owner):** a separate permission. `SAVINGS_PAYOUTS_MANAGE` now guards approving, paying and rejecting savings withdrawals, and dual control (A-19) counts staff holding it. `SAVINGS_MANAGE` keeps plan management; `SAVINGS_PAYMENTS_REVIEW` keeps receipt review.
- **Still open (scheduled):** reversing a plan's first deposit (§2.10 step 4) in P3-09. The screen to correct a payment's value date after confirmation was built in P3-07 (Payments → Recently confirmed; see OQ-24). Both are in the CLAUDE.md hand-over notes. `recalculateSavingsPeriodForfeiture` already restores interest when a corrected value date falls inside the grace window.

### OQ-12: Re-posting accruals after a cleared forfeiture
- **Context:** When a period's forfeiture is cleared (value-date correction), its lots' reversed accruals must be posted again.
- **Resolved (owner):** back-dated. The reversed dates are re-posted immediately, each with its original accrual date as the journal effective date, using the next `SavingsInterestAccrual.postingSeq` (unique `(lotId, accrualDate, postingSeq)`). The reversed rows and journal reversals stay as history.

## 6. Loans workflow (P3-04)

### OQ-13: How long a loan offer stays open (P3-04)
- **Context:** §4.1 says an offer "can be declined or expire" and §2.7 that "a declined or expired offer releases any reservation", but no period is given.
- **Current Assumption:** Setting `loanOfferValidityDays` = 14 days from approval. An `APPROVED` or `AWAITING_RECONSENT` loan not accepted (and, for re-consent, not re-consented) by then becomes `EXPIRED`; reservations are released and an unpaid fee is waived. `lib/jobs/loan-offers.job.ts` does this (idempotent, catch-up); until P4-04 schedules it, staff can run it from the admin action `expireLoanOffersAction`, and an expired offer can never be accepted.
- **Action Required:** Owner to confirm the period.

### OQ-14: Loan interest paid before its instalment's due date (P3-04)
- **Context:** §2.12 recognises loan interest on each instalment's due date (A-18) and posts receipt allocations to interest as a credit to `LOAN_INTEREST_RECEIVABLE`. Early settlement (A-23) and paying ahead collect interest before the recognition job has debited the receivable, so that loan's interest receivable is temporarily in credit (it behaves like unearned interest) until the due dates pass.
- **Current Assumption (conservative):** Follow the §2.12 posting table exactly; no new ledger account. The interest-recognition job (P3-06/P4-04) must still recognise every instalment on its due date, including instalments already paid or settled early, so the receivable nets to zero.
- **Action Required:** Accountant to confirm, or to ask for an `UNEARNED_LOAN_INTEREST` account (a later, separate change).

### OQ-15: Guarantor withdraws consent after approval but before disbursement (P3-04)
- **Context:** §2.7 lets a guarantor withdraw "while the application is still awaiting admin activation" and says approval needs a consenting guarantor, but does not say what happens to an already approved or accepted offer.
- **Current Assumption (conservative):** The offer is `CANCELLED` (reservations released, unpaid fee waived). The member may apply again with another guarantor. A pending application simply stays pending and cannot be approved.
- **Action Required:** Owner to confirm, or prefer letting the member nominate a replacement guarantor on the same offer.

## 7. Recovery cases (P3-06B)

### OQ-19: How a write-off is recorded (P3-06B)
- **Context:** §2.4 lets the OWNER write off a case: post bad-debt expense and release reservations "only after the write-off is recorded". The instalment and contribution-period models had no field for a written-off amount, and every balance treated `due − paid` as still owed.
- **Resolved (owner, 2026-12-02): option (a).** New columns `LoanInstalment.principalWrittenOff` / `interestWrittenOff` and `EAjoContributionPeriod.contributionWrittenOff` (plus `writtenOffOn`); written-off penalties are added to `penaltyWaived`. Every "still owed" calculation subtracts them (instalment/period outstanding, settlement quote, loan exposure, statuses, wallet and receipt allocation, e-ajo reservation/completion, recovery). The lateness engine treats a written-off amount as settled from `writtenOffOn` (no penalty afterwards) but never as paid. Journal: `Dr BAD_DEBT_EXPENSE / Cr` the loan penalty, interest and principal receivables (e-ajo: penalty receivable and the contribution account, i.e. the advance receivable). OWNER only, with step-up and a reason; the loan gets `isDefaulted = true` as a history flag. Reservations are released afterwards by the normal refresh (lower exposure, completion).
- **Safeguard added:** e-ajo arrears can only be written off after the participant's payout (before it the cooperative has advanced nothing; cancel the participation instead).

### OQ-20: Which savings are taken first in recovery (P3-06B)
- **Resolved (owner, 2026-12-02):** matured plans first, then lots of active plans from the newest value date backwards. A lot that is used, even partly, loses all its accrued interest (as on an early withdrawal); untouched lots keep earning. A plan with a withdrawal pending is not used. A plan whose principal is used up becomes `WITHDRAWN` with `withdrawalKind = RECOVERY`.

### OQ-21: E-ajo arrears and the own-loan lock / e-ajo guarantor (P3-06B)
- **Resolved (owner, 2026-12-02):** (1) for an e-ajo obligation, savings locked for the member's own loan are not used (wallet credit still is). (2) The e-ajo guarantor stage is only available after the participant's payout was paid. When guarantor money is used, `refreshEAjoParticipant` keeps the guarantor's total burden (recovered + still reserved) within the advance they secured.

### OQ-22: Record of a guarantor's savings used for a borrower's debt (P3-06B)
- **Resolved (owner, 2026-12-02):** the use must be recorded and visible to Crystal Kairos staff, the borrower and the guarantor, **for reference and disputes only**. Crystal Kairos does not collect the amount for the guarantor and does not coordinate the settlement: the borrower and the guarantor settle it between themselves outside the app. No receivable between the members is created.
- **Implementation:** `RecoveryFunding` rows with `source = GUARANTOR_SAVINGS` are the record (`getGuaranteeUsageRecordsQuery`): shown on the guarantor's Guarantees page, the borrower's loan and e-ajo pages and the staff case screen, each with that statement; the execution emails say the same.

## 8. Payment review (P3-07)

### OQ-23: Staff creating records for members (P3-07)
- **Context:** The guide disables admin functions that create savings, loan or e-ajo records ad hoc "until owners decide otherwise". Before P3-07 staff could create a loan in any status with fallback rates, subscribe a member to a savings plan, file an e-ajo application for a member, and record a payment transaction for a member.
- **Resolved (owner, 2026-12-02):** staff **may enrol members on their behalf** — subscribe them to a savings plan or file their e-ajo application (for members without a phone). Both go through exactly the same rules as the member's own action (snapshot rate, `PENDING` plan with no schedule; slot capacity, guarantor consent, approval) and are audited with the staff member as actor. Still refused in the server action (`AD_HOC_CREATION_DISABLED`, audited as `SECURITY.AD_HOC_CREATION_BLOCKED`): creating a **loan** directly (any status, fallback rates — a loan always starts as the member's own application) and **recording a payment** for a member (members upload receipts; staff review them). Creating a member account for migration stays. Historical balances come in through the controlled import (P5-04).
- **Updated in UF-05 (owner review, 2026-12-08):** both on-behalf enrolment flows are now controlled by separate owner-only society settings — `allowStaffEnrolSavings` and `allowStaffEnrolEAjo` — **both off (`false`) by default**, managed in **Admin Settings → Society** (`requireOwner` + step-up, every change audited with old and new values). When a switch is off, the corresponding button on the member detail page is hidden and the server action (`createSavingsForMemberAction` / `addMemberToEAjoGroupAction`) refuses with `STAFF_ENROLMENT_DISABLED`.

### OQ-24: Ledger date after a value-date correction (P3-07)
- **Context:** Staff can correct a confirmed receipt's value date (Payments → Recently confirmed). The correction moves the payment, its savings lots (interest reversed and re-posted from the new date) and re-runs lateness for every affected loan, e-ajo participation and plan.
- **Resolved (owner, 2026-12-02):** keep the record of both dates. The receipt's original journal entry keeps its effective date (the amounts and accounts do not change), and the `PAYMENT.VALUE_DATE_CORRECTED` audit event records the **old date, the new date and the reason** (plus who corrected it). A payment that started a savings plan cannot be corrected in place (its date anchors the plan's start and maturity) — reverse and confirm again (P3-09). A move of more than `maxBackdateDays` (30) days needs the owner.

## 9. Wallet withdrawals (P3-08)

### OQ-25: What "overdue obligation" blocks a wallet withdrawal (P3-08)
- **Context:** §P3-08 / A-15: "the request is refused if the member has any overdue obligation (automatic wallet application runs first)". The guide does not say which obligations count, whether a receipt still in review clears them, or whether approval re-checks.
- **Resolved (owner, 2026-12-02): as assumed.** After `applyWallet(AUTO)`, any **loan instalment or e-ajo contribution** whose due date is before today with anything outstanding (principal, interest, contribution or assessed penalty) blocks the request — including one covered by a receipt still in review (`findOverdueObligations` in `lib/services/withdrawal.service.ts`). Missed **regular-savings** periods do not block (they are not debts; blocking would trap wallet money, D-12). Unpaid fees do not block. Approval re-checks; if the member fell overdue after asking, approval is refused and staff reject the request so the released money can pay the overdue item.

### OQ-26: Wallet withdrawal minimum, processing time and dual control (A-15, A-19)
- **Resolved (owner, 2026-12-02):**
  - Minimum ₦1,000 (`minWalletWithdrawal` society setting). No processing-time deadline.
  - An **ageing alert**: the admin queue flags requests waiting longer than `walletWithdrawalAgeingAlertHours` (society setting, default 48 hours) and shows how many are overdue for attention. It is a flag only — nothing is cancelled or blocked.
  - **Dual control (A-19, same rule as the wave 3 gate):** approval and the recorded transfer are done by two different staff members; the OWNER may substitute for both only when no second active eligible staff member exists (`enforceDualControl`), and the payment is then flagged `SINGLE_OPERATOR` in the audit log.

## 10. Reversals (P3-09)

### OQ-27: Reversal authority, thresholds and what the app reverses (A-13, A-19, §2.10)
- **Resolved (owner, 2026-12-02, wave 4 gate):** a payment or payout above **₦500,000** (`reversalOwnerThreshold`, strictly above) or confirmed/paid **more than 30 days** ago can only be reversed by the **OWNER**. The OWNER acts **alone** (no second approver for large reversals; the guide's A-19 "large reversals by different staff" is replaced by this owner decision). Every reversal needs `PAYMENTS_REVERSE`, a reason (≥ 5 characters) and a fresh step-up.
- **Assumptions (conservative, owner to confirm):**
  - A reversed **recovery** step restores the savings balance, reopens a plan the recovery closed (`ACTIVE`, or `MATURED` after its maturity date), gives the guarantor's reservation back and restores the lot's **interest** (the recovery was a mistake), unless another active recovery still uses the lot; missed accruals are re-posted back-dated.
  - A reversal that would reverse a deposit into a savings plan that is `WITHDRAWAL_PENDING` / `WITHDRAWN` is refused (`SAVINGS_PLAN_PAID_OUT`).
  - Payout reversals are supported for **wallet withdrawals, e-ajo payouts and loan disbursements** only. **Savings payouts and member settlements** are refused (`DISBURSEMENT_REVERSAL_UNSUPPORTED`) until a flow is agreed. A loan disbursement can be reversed only while the loan has no active repayment, penalty accrual or recovery case.
  - A capacity alert is raised only when the reversal makes a member's cover **worse** than before it (gaps that already existed are not re-flagged).
  - A reversed wallet top-up reopens wallet payments (`WALLET` source and wallet-funded recovery steps) made **after** it, newest first, whole payments at a time, until the available wallet covers the credit.
  - Reversal journal entries are dated the reversal day (the original entries keep their dates).
## 11. Reconciliation (P3-10)

### OQ-28: A refund of an unidentified deposit is not a `Disbursement` row (P3-10)
- **Context:** §P3-10 says a refund "creates a `Disbursement` (`REFUND`)" and A-20 says "refunds are disbursements". `Disbursement` requires a member (`recipientUserId`) and one of the member's `BankAccount`s; the sender of unidentified money is usually not a member and has no account in the app.
- **Resolved (owner, 2026-12-03):** money sent by a stranger by mistake is **settled offline**; the app does not pay it out or track a payee. The **Refund** action stays as a **record only**: after the offline transfer, staff record it on the `UnidentifiedDeposit` (recipient name, bank, account number, transfer reference, date, evidence) so the books match the bank (journal Dr `SUSPENSE_UNIDENTIFIED` / Cr `COOPERATIVE_CASH`, key `suspense-refund:{id}`). Behind `RECONCILIATION_MANAGE` and step-up. No `Disbursement`, not on the payouts overview; it appears in the reconciliation cash list and export.
- **Still open:** the owner did not decide on a second approver for recording a refund; it stays single staff + step-up (the money has already left the bank when it is recorded).

### OQ-29: One cash account for all society bank accounts (P3-10)
- **Context:** the ledger has a single `COOPERATIVE_CASH` account; payments do not record which society bank account received them in the journal.
- **Resolved (owner, 2026-12-03):** the cooperative has **one bank account** for now. One reconciliation per statement date against that account, as implemented. A per-account cash ledger is needed only if a second account is opened.

### OQ-30: Bank charges and other statement-only debits (P3-10)
- **Context:** charges, stamp duty or interest the bank posts appear on the statement but have no journal entry, so they show as a reconciliation difference.
- **Implemented in P3-10:** the difference must be explained in writing before marking the reconciliation `RECONCILED`; nothing is posted.
- **Resolved (owner, 2026-12-03):** staff may post bank charges (and similar statement-only items) as journal entries **with owner approval**. To be built in a **follow-up PR** (not part of P3-10): staff draft the posting (amount, date, statement line, evidence), the OWNER approves, then Dr an expense account (new ledger account, e.g. `BANK_CHARGES_EXPENSE`) / Cr `COOPERATIVE_CASH` (bank interest the other way); the posting shows in the reconciliation cash list so it can be ticked.
- **Implemented in P3-10B (`feat/p3-10b-bank-charges`):** `BankStatementPosting` drafted by `RECONCILIATION_MANAGE`, approved/rejected/reversed by the OWNER (approve and reverse need step-up), new accounts `BANK_CHARGES_EXPENSE` and `BANK_INTEREST_INCOME`, `/admin/reconciliation/bank-postings`, owner dashboard alert for drafts waiting. Assumptions in A-21.
- **Resolved (owner, 2026-12-03):** (1) no accountant confirmation is needed for the two new ledger accounts; (2) items dated on or before an already `RECONCILED` statement are refused and are dated in the open period instead (A-21); (3) the owner may approve a draft they made themselves (audit `ownDraft`).

## 12. Notifications (P4-02)

### OQ-31: Which events email staff, and where staff notices go (P4-02)
- **Context:** The guide asks for email and in-app notifications per recipient but does not say which staff events should also email. Before P4-02 the "new member registered" email went to the single `ADMIN_EMAIL` inbox and was stored against whichever user was OWNER.
- **Resolved (owner, 2026-12-03): as assumed.**
  - Staff notices go to each **active** OWNER and each active ADMIN holding the permission that acts on the event (e.g. `PROFILE_CHANGES_REVIEW`, `WALLET_WITHDRAWALS_REVIEW`, the receipt-review permission of the product); one row each. `ADMIN_EMAIL` is no longer read.
  - New receipts, new profile-change requests and new wallet-withdrawal requests notify staff **in-app only** (an email per receipt would flood inboxes). Review-SLA breaches, new recovery cases, e-ajo payouts becoming due, member registrations, unidentified deposits and settlement actions also email.
  - Members get every decision about their money in-app **and** by email; the review-shield and withdrawal-received acknowledgements are in-app only. Account lock and deactivation notices are email only (the member cannot sign in to see them).
  - Rejection reasons written by staff are shown to the member (payment, profile change, loan, e-ajo, withdrawal); the internal reason for a penalty waiver is not.
- **Where to change:** `features/notification/catalogue.ts` (audience and default channels per event).

## 13. Member settlement (P3-11)

### OQ-32: Loan interest still to come when a borrower dies or exits (§2.13, D-11)
- **Context:** The guide says settlement pays "outstanding obligations" from the member's money but not whether the scheduled
  interest of instalments that are not yet due is still owed after a death.
- **Resolved (owner, 2026-12-04): as assumed.** The whole remaining schedule is owed: every instalment's outstanding principal
  + scheduled interest + penalties accrued before the event date (`getLoanInstalmentOutstanding`). Nothing is waived
  automatically; the OWNER can still waive penalties or write off what remains. If future interest should be dropped, the loan
  needs a death/exit quote (like the early-settlement quote) used by both the summary and the wallet application.

### OQ-33: Savings interest up to the date of death or exit (A-16)
- **Resolved (owner, 2026-12-04): as assumed.** The member keeps the monthly interest accruals **posted on or before** the event
  date; there is no pro-rata interest for the part-month. Accruals dated after it are reversed on approval
  (`SETTLEMENT_EVENT_DATE`). Regular-savings forfeiture is evaluated as of the day before the event date, so a missed period after
  the death does not forfeit interest. No early-withdrawal interest loss is applied (the plan does not end by the member's choice).

### OQ-34: Money that arrives after the owner approved the figures
- **Context:** A receipt confirmed or a refund credited after approval lands in the frozen member's wallet.
- **Resolved (owner, 2026-12-04): as assumed.** Closing is refused while the wallet holds money (`WALLET_NOT_EMPTY`); there is no flow yet to add that money to
  the payable or to pay it out. Staff must raise it with the owner. A follow-up could allow a second "top-up" approval that posts
  `settlement-payable:{caseId}:2` and adds payee amounts. The same applies to obligations that appear after approval.
- **Also confirmed:** approval is refused while the member still guarantees another member (the reservation keeps their savings
  locked, §2.7); the guaranteed member must replace the guarantor or settle first. Recovering a settled member's shortfall from
  their own guarantor needs the OWNER (`SETTLEMENT_GUARANTOR_OWNER_ONLY`, §2.13 rule 4).

### OQ-35: `Disbursement.bankAccountId` is nullable for settlement payouts (P2-07 area)
- **Context:** Payees (next of kin, heirs) are not members and have no `BankAccount` row, but every disbursement required one.
- **Resolved (owner, 2026-12-04): as built in P3-11.** `bankAccountId` is nullable only for `MEMBER_SETTLEMENT` (CHECK
  `disbursements_bank_account_required`); the verified account snapshot is on `SettlementPayee`. The generic disbursement flow
  refuses `MEMBER_SETTLEMENT` (`USE_SETTLEMENT_FLOW`); payouts overview reads the payee snapshot.

### OQ-36: Payee account must be in the payee's own name
- **Resolved (owner, 2026-12-04): as assumed.** Each payee's account is resolved with the bank provider and the name must match
  the payee's name (same name check as members' accounts); there is no override. Paying an estate account, a solicitor or a
  guardian for a minor would need an owner-approved override with evidence, not built yet. The next of kin's account on the
  profile is shown for reference only and is never paid without this check.

### P3-11 follow-ups (to be added, owner 2026-12-04)
Not owner questions any more; work still to build, listed in CLAUDE.md ("From P3-11 → to be added"):
1. Reversal of a settlement payout (`reverseDisbursement` refuses `MEMBER_SETTLEMENT` today).
2. Notices about a settlement to the member's email and to the next of kin (only staff are notified today).
3. A second owner approval for money that arrives after approval (OQ-34), and an owner-approved override for payee
   accounts not in the payee's name (estate, solicitor, guardian; OQ-36).

## 14. Scheduled jobs (P4-04)

### OQ-37: Reminder rules and the order of the daily run (P4-04)
- **Context:** The guide asks for reminders "3 days before, on the due date, at maturity, consent pending, queue
  ageing" without saying how they are grouped, and lists "penalties … first, then wallet auto-apply", while the P3-06
  hand-over says wallet auto-apply should run before the penalty evaluation.
- **Resolved (owner, 2026-12-04): as assumed** (implemented in P4-04):
  1. One reminder notice per member per day (in-app + email) listing everything due, not one per instalment.
  2. **Daily** savings plans and daily e-ajo groups get no due reminders (a notice every day would be noise); weekly
     and monthly ones do. Penalty notices still go out for daily e-ajo.
  3. After an outage, only reminders still relevant are sent: the "due" reminder up to day +7; from day +8 the member
     gets the penalty digest instead. A run never looks back more than 14 days.
  4. Guarantor requests still waiting `dueReminderLeadDays` (3) days after they were sent get one reminder.
  5. Queue ageing for staff is covered by the existing `review-sla` (receipts) and `unidentified-deposit-ageing` jobs;
     wallet withdrawals keep their ageing flag on the queue page (no notice).
  6. Wallet auto-apply runs **before** penalties (P3-06 hand-over). The value-date engine gives the same balances in
     either order; this order avoids accruing a penalty that the wallet payment then reverses.
- The owner confirmed in particular: one combined reminder per member per day, no reminders for daily plans, and wallet
  auto-apply before the penalty evaluation.

## 15. Pre-launch member import (P5-04)

### OQ-38: What the import brings in, and the opening cash entry
- **Context:** The owner confirmed (wave 7 gate, 2026-12-07) that existing members will be imported, as CSV files.
  The guide asks for opening balances as reviewed journal entries against `OPENING_BALANCE_EQUITY`, but does not say
  which balances. Open savings plans, loans and e-ajo positions each need schedules, lots or slots that cannot be
  derived from a single balance.
- **Current implementation (conservative, ASSUMPTION OQ-38):**
  1. Members are imported with their profile and membership number (APPROVED, no password; the owner sends the
     "set your password" email when ready: `--send-activation`).
  2. Only **wallet** opening balances are imported: money the cooperative holds for a member is credited to their
     wallet (Dr `OPENING_BALANCE_EQUITY` / Cr member wallet). The member then pays into new plans from the wallet.
     `balance_type` values other than `WALLET` are refused in the dry run.
  3. Outstanding loans, running savings plans (with their interest so far) and e-ajo positions are **not** imported;
     they need a decision: settle them offline before launch, or build a dedicated import per product.
  4. The import posts only the member side. The matching cash side (Dr `COOPERATIVE_CASH` / Cr
     `OPENING_BALANCE_EQUITY` for the bank balance on the cut-over date) is an owner/accountant entry that is not
     built yet; `pnpm reconcile:ledger` shows the `OPENING_BALANCE_EQUITY` balance it must cover.
- **Action Required:** Owner (and accountant): confirm 2–4, or say which other balances must be imported and how the
  opening cash entry should be recorded.
- **Deferred (owner, 2026-12-07):** the owner will put this question to the society's owners **after all delivery waves
  are complete and before go-live** (before real members use the app and before any real import is applied). Until
  then the conservative implementation above stays. This decision is a **go-live blocker**: it is on the pre-launch
  checklist (CLAUDE.md "Wave 9" owner gate, P5-05 launch readiness).


## 16. UI fix waves (FW1–FW4)

### OQ-39: Registration bank lookup and date of birth (UF-02)
- **Context:** The registration bank step called the signed-in `resolveAccountNameAction`, so people registering got
  "Please sign in", and `register` stored whatever account name the browser sent. The fix-wave plan asks for a public,
  rate-limited lookup, a server-side re-resolution, and an 18+ date of birth.
- **Implemented (UF-02):**
  1. Public lookup `resolveRegistrationAccountNameAction` (`models/auth/registration-bank.ts`): no session, bank code
     from the bank list only, returns only the account name. Limits: **20 lookups per IP per hour** and **10 per email
     per hour** (`REGISTRATION_RESOLVE_LIMITS`), counted in the new `rate_limit_counters` table (hashed keys, works
     across server instances). `register` resolves the account again and counts against the same limits.
  2. If the account cannot be resolved when the form is submitted (bank not in the list, bank says the account does
     not exist, provider down, limit reached), **the registration is refused** with a message that the bank step can
     be skipped. It is never stored with an unverified name.
  3. **No name-match rule at registration** (as before; UF-09 adds the policy). The bank's name is stored and shown to
     staff on approval.
  4. Date of birth: required in the form, **18 to 100 years old** on the Lagos calendar; `register` checks it again
     when given (quick registration from older clients may omit it). Date of birth is not editable anywhere else today
     (profile and profile-change forms have no date-of-birth field; the member import keeps the file's value), so the
     rule applies only to registration. Existing rows are not re-checked.
- **Resolved (owner, 2026-12-08): as implemented.** The limits in 1 (20 per IP and 10 per email per hour) are confirmed,
  and a registration whose bank account cannot be verified is refused with a message that the bank step can be skipped
  (rather than registering the member without the account).

### OQ-40: Bank account name-match policy, titles/initials, staff override, and policy tightening (UF-09)
- **Context:** Previously, `checkNameSimilarity` used a fixed heuristic that accepted single-token overlaps and allowed
  staff to add mismatched accounts without a written reason or step-up. The owner asked for a configurable policy
  (`STRICT` / `PARTIAL` / `RELAXED`) in **Admin Settings → Society** with clear rules for titles, initials, overrides,
  and policy tightening.
- **Resolved (owner, 2026-12-08) and implemented (UF-09):**
  1. **Setting:** `bankNamePolicy: 'STRICT' | 'PARTIAL' | 'RELAXED'`, default **`PARTIAL`**, managed by the OWNER with
     step-up in **Admin Settings → Society** (alongside UF-04's `mfaTrustedDeviceDays`).
  2. **Normalisation & rules (`lib/domain/bank-name-policy.ts`):** case-insensitive, diacritics/punctuation/extra spaces
     stripped; honorific/professional/traditional **titles are ignored** (`IGNORED_NAME_TITLES`); single-letter
     **initials (`T`, `T.`) do not count** as matching names.
     - `STRICT`: same set of name tokens in any order (at least 2 tokens).
     - `PARTIAL`: at least 2 distinct tokens in common in any order (works both ways: 2-name member vs 3-name account
       and 3-name member vs 2-name account; 1 token in common or a 1-name member is rejected).
     - `RELAXED`: any resolved account name is accepted (still stored and shown to staff).
  3. **Where enforced:** adding a bank account, registration (`register` + early preview on `resolveRegistrationAccountNameAction`),
     bank-detail profile changes, setting/requesting an account as primary (`BANK_NAME_POLICY_MISMATCH`), and
     `getProfileCompletion` (live check, not stored: a non-compliant primary account is treated as missing so every
     product and payout gate blocks immediately).
  4. **Staff override:** staff (`PROFILE_CHANGES_REVIEW` or `MEMBERS_APPROVE`) may override a mismatch only with a
     written reason of **at least 10 characters** and fresh **step-up verification**. The account records
     `nameCheckOverrideAt` / `nameCheckOverrideBy` / `nameCheckOverrideReason` so live policy checks accept it, and an
     audit event `BANK.NAME_POLICY_OVERRIDDEN` logs the policy, member, actor, masked account number, and reason (never
     the full account number).
  5. **Tightening the policy:** **no grace period** — blocks apply immediately. Affected active members are notified
     **once** per policy level (in-app and email, `NotificationEventType.BANK_POLICY_CHANGED`, deduplicated per
     `(dedupeKey, recipientId, channel)`). **Already-approved payouts** are still paid to the snapshotted account they
     were approved with; **requested but not yet approved** withdrawals are checked against the new rule on approval.
  6. **Disputes:** wallet withdrawal request and approval audit metadata record `bankNamePolicy`, `bankNameMatch`, and
     `bankNamePolicyOverridden` (no full account number).
  7. **Accounts accepted before UF-09 (review, 2026-12-09):** they are judged by the same live rule (no grandfathering, in
     line with "no grace period"), so some members are blocked on deploy. The daily job `bank-name-policy-compliance`
     tells each of them once, and staff can accept an account from the member page with a reason and step-up.
     **Open for the owner:** whether accounts that existed before UF-09 should instead be accepted automatically
     (a one-off override recorded by the system).

### OQ-41: Next-of-kin account name that shares no name with the next of kin (UF-13)
- **Context:** UF-13 resolves the next of kin's bank account with the bank (registration, the member's change request
  and the staff direct update); the account name is no longer typed. `bankNamePolicy` does **not** apply: the account
  belongs to the next of kin, not the member. The plan asks the owner whether a resolved name that shares no name with
  the next of kin should **block** the save or only **warn**.
- **Resolved (owner, 2026-12-09): warn only** (implemented in UF-13). The form shows "This account name
  shares no name with your next of kin…" (titles and initials ignored, `nextOfKinNameSharesToken` in
  `lib/domain/next-of-kin.ts`); the change request stores `nameSharesToken: false` and the review queue shows
  "Account name shares no name with the next of kin" to the reviewer, who decides. Audit metadata records
  `accountNameSharesKinName`. Registration accepts it the same way.
- **Also decided in UF-13 (conservative):** next-of-kin change requests stored before UF-13 carry an account name the
  member typed; approving them is refused (`NEXT_OF_KIN_UNVERIFIED_REQUEST`) and the queue tells staff to reject and
  ask the member to resubmit. Registration no longer stores `'Not Specified'`: a next of kin is either skipped or
  complete with a resolved account; legacy rows with that placeholder are shown as "Not provided".
- The owner chose "warn" over "block" on 2026-12-09: spouses and relatives often bank under a different surname, so the
  reviewer decides.



## 17. Launch readiness (P5-05)

### OQ-42: Account-security screens for incident response (security-review F-01)
- **Context:** the server actions to reset a user's MFA (`resetMfaAction`), unlock an account
  (`unlockUserAccountAction`) and deactivate a member or staff account (`deactivateUserAction`) exist and are
  guarded (OWNER for staff, step-up for MFA reset), but no screen calls them, and there is no way for the OWNER to
  sign another user out everywhere. The incident runbooks (`docs/operations/incident-response.md` §4–6) therefore
  need the developer for a locked-out staff member or a compromised account.
- **Not built in P5-05** (a documentation/monitoring step; one guide step per PR). Conservative position: the runbooks
  describe the developer-assisted procedure and the release checklist lists F-01 as a **launch blocker**.
- **Resolution (owner, 2026-12-10):** build the screens in a follow-up PR. Done in `fix/account-security-controls`:
  an "Account security" panel on the member page and on the new owner-only staff page `/admin/settings/staff/<id>`
  (reset MFA, unlock, deactivate, reactivate, OWNER-only "sign out everywhere"); reason (10–500 characters) and step-up
  on every action, rules re-checked on the server (`lib/domain/account-security.ts`,
  `lib/services/account-security.service.ts`), audited with the reason. Conservative choices: staff accounts are
  handled by the OWNER only, nobody acts on their own account here, and the owner account cannot be deactivated.
  "Sign out everywhere" tells the user in-app and by email (catalogue event `SIGNED_OUT_EVERYWHERE`, owner request
  2026-12-10). **Resolved.**

### OQ-43: Production database plan and point-in-time recovery
- **Context:** guide P5-05 requires automated backups with point-in-time recovery and a tested restore drill before
  real data. Owner decision 2026-12-09: the database is **Prisma Postgres**. Prisma documents PITR only on the Pro
  (7 days) and Business/Enterprise (30 days) plans; Free/Starter have no PITR.
- **Action Required:** Owner: choose the plan (Pro at least) and record it, the PITR window and the snapshot retention
  in `docs/operations/release-checklist.md` → "Backup configuration"; then run the restore drill.
