# Domain State Machines & Lifecycle Transitions

This document defines every stateful lifecycle enum, its allowed state transitions, guarding conditions, actors, and atomic side effects for the Crystal Kairos system, extending **§4.1** of the Implementation Guide.

> [!IMPORTANT]
> **Engineering Invariant:**
> Generic admin forms and client mutations must **never** set arbitrary enum statuses. Every transition must be executed through a dedicated domain service method backed by a concurrency-safe atomic conditional update (`updateMany` with expected status or PostgreSQL advisory lock) verifying that exactly one row transitioned.

---

## 1. Summary of State Machines

| Model | State Enum Field | Terminal States | Concurrency Mechanism |
|---|---|---|---|
| `Membership` | `status` | `APPROVED`, `REJECTED`, `EXPIRED` | Conditional update (`count === 1`) |
| `ProfileChangeRequest` | `status` | `APPROVED`, `REJECTED`, `CANCELLED` | Advisory lock on `memberId` + conditional update (`count === 1`) |
| `PaymentSubmission` | `status` | `CONFIRMED`, `REJECTED`, `CANCELLED` | Conditional update (`count === 1`) |
| `Payment` | `status` | `REVERSED` | Advisory lock on `paymentId` |
| `Savings` (Plan) | `status` | `WITHDRAWN`, `CANCELLED` | Advisory lock on the member (`lockMembers`) + conditional `transition()` |
| `SavingsPeriod` | `status` | `COMPLETED`, `WAIVED` | Derived from payment allocations |
| `Loan` | `status` | `COMPLETED`, `REJECTED`, `DECLINED`, `CANCELLED`, `EXPIRED` | Conditional update + Advisory lock |
| `LoanInstalment` | `status` | `COMPLETED`, `WAIVED` | Derived from payment allocations |
| `GuaranteeRequest` | `status` | `DECLINED`, `RELEASED`, `REPLACED`, `CANCELLED` | Advisory lock on `guarantorId` |
| `GuaranteeReservation` | `status` | `RELEASED`, `CONSUMED` | Advisory lock on `guarantorId` |
| `EAjoGroup` | `status` | `COMPLETED`, `CANCELLED`, `REJECTED` | Conditional update (`count === 1`) |
| `EAjoMember` | `status` | `COMPLETED`, `CANCELLED`, `REJECTED` | Advisory lock on `groupId` + member lock + conditional update |
| `EAjoContributionPeriod` | `status` | `COMPLETED`, `WAIVED` | Derived from payment allocations |
| `EAjoPayout` | `status` | `PAID`, `CANCELLED` | Member advisory lock + conditional update; dual control on PAID |
| `Disbursement` | `status` | `PAID`, `CANCELLED`, `FAILED` | Advisory lock on `disbursementId` |
| `WalletWithdrawal` | `status` | `PAID`, `REJECTED`, `CANCELLED`, `FAILED` | Advisory lock on `memberId` + conditional update; dual control on PAID (§2.9A) |
| `RecoveryCase` | `status` | `CLOSED_PAID`, `CLOSED_WAIVED`, `CLOSED_WRITTEN_OFF` | Conditional update on `caseId` |
| `UnidentifiedDeposit` | `status` | `REFUNDED` (`ASSIGNED`/`MATCHED` return to `UNMATCHED` only when their payment is reversed) | Advisory lock on the deposit id + conditional `transition()` (P3-10) |
| `BankReconciliation` | `status` | `RECONCILED` (`DISCREPANCY` can still be reconciled) | Advisory lock on the reconciliation id + conditional `transition()` (P3-10) |
| `BankStatementPosting` | `status` | `REJECTED`, `CANCELLED`, `REVERSED` (`POSTED` can only become `REVERSED`) | Advisory lock on the posting id + conditional `transition()` (P3-10B) |
| `MemberSettlementCase` | `status` | `CLOSED`, `CANCELLED` | Advisory lock on `memberId` (`lockMembers`) + conditional `transition()`; one non-cancelled case per member (partial unique index) |
| `PolicyUpdateDraft` | `status` | `SENT`, `DISCARDED` | Conditional update (`count === 1`) |
| `NotificationCampaign` | `status` | `SENT`, `CANCELLED`, `FAILED` | Conditional update (`count === 1`) + per-recipient `dedupeKey` (P4-05) |
| `JobRun` | `status` | `SUCCEEDED`, `FAILED` | Advisory lease lock |

---

## 2. Detailed State Machine Catalog

### 2.1 Membership Lifecycle (`MembershipStatus`)

```mermaid
stateDiagram-v2
    [*] --> PENDING: Member Registers
    PENDING --> APPROVED: Admin approves (Assign CK-000001 sequence)
    PENDING --> REJECTED: Admin rejects (Reason required)
    APPROVED --> EXPIRED: [DEPRECATED / UNUSED D-19]
```

- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | `PENDING` | `APPROVED` | Profile essentials complete, user is active, no existing membership | Staff with `MEMBERS_APPROVE` | Generate `CK-000001` member number from sequence, record `approvedAt`, `approvedBy`, send approval notification. |
  | `PENDING` | `REJECTED` | Rejection reason supplied | Staff with `MEMBERS_APPROVE` | Record `rejectionReason`, notify applicant. |
  | `APPROVED` | `EXPIRED` | **Disabled** (D-19): Membership expiry has no behaviour in this build. | None | None |

---

### 2.1A Profile Change Request (`ProfileChangeStatus`) — P3-02B

```mermaid
stateDiagram-v2
    [*] --> PENDING: Member submits change (one PENDING per member per change type)
    PENDING --> APPROVED: Reviewer approves (change applied in same transaction)
    PENDING --> REJECTED: Reviewer rejects (reason required)
    PENDING --> CANCELLED: Member cancels own request
```

- **Change types:** `PRIMARY_BANK` (switch default payout account), `BANK_DETAILS` (replace bank/account number of an existing account; resolved server-side), `NEXT_OF_KIN` (UF-13: the next of kin's account is resolved server-side on submission; a request stored before UF-13 without `bankCode` cannot be approved, `NEXT_OF_KIN_UNVERIFIED_REQUEST`, only rejected).
- **Concurrency:** every submission, approval, rejection and cancellation runs in one transaction that first takes `lockMembers(tx, [memberId])`, then moves the status with a conditional `updateMany({ where: { id, status: 'PENDING' } })` that must affect exactly one row (`STALE_STATE` otherwise). The audit event is written in the same transaction.
- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | — | `PENDING` | Actor is the member (role `USER`); no other `PENDING` request of the same type; payload validated for its type | Member | Snapshot previous value; audit `PROFILE_CHANGE.SUBMITTED`. |
  | `PENDING` | `APPROVED` | Reviewer differs from the member; payload re-validated; target account still belongs to member, is verified and not registered by another active member (A-22) | Staff with `PROFILE_CHANGES_REVIEW` | Apply the change (exactly one primary account is kept); audit `PROFILE_CHANGE.APPROVED`. |
  | `PENDING` | `REJECTED` | Reason (≥ 3 chars) | Staff with `PROFILE_CHANGES_REVIEW` | Active values unchanged; audit `PROFILE_CHANGE.REJECTED`. |
  | `PENDING` | `CANCELLED` | Request belongs to the actor | Member | Audit `PROFILE_CHANGE.CANCELLED`. |

---

### 2.2 Payment Submission (`PaymentSubmissionStatus`)

```mermaid
stateDiagram-v2
    [*] --> SUBMITTED: Member uploads receipt
    SUBMITTED --> CONFIRMED: Admin verifies bank credit & value date
    SUBMITTED --> REJECTED: Admin rejects receipt (Reason required)
    SUBMITTED --> CANCELLED: Member cancels submission before review
    REJECTED --> [*]: Re-upload creates NEW submission (resubmissionOfId)
```

- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | `SUBMITTED` | `CONFIRMED` | Money verified in bank statement; value date verified; no duplicate file hash / bank ref | Staff with review permission | Create `Payment` record; create `PaymentAllocation` rows; post double-entry journal; invoke `recalculateLateness()`. |
  | `SUBMITTED` | `REJECTED` | Reason required; receipt preserved | Staff with review permission | Remove review shield; trigger catch-up penalty calculation; notify member to re-upload. |
  | `SUBMITTED` | `CANCELLED` | Submission still in `SUBMITTED` state | Submitting Member | Drop review shield; notify staff review queue. |

---

### 2.3 Payment Record Lifecycle (`PaymentStatus`)

```mermaid
stateDiagram-v2
    [*] --> CONFIRMED: Created from PaymentSubmission
    CONFIRMED --> REVERSED: Admin executes reversal cascade
    REVERSED --> [*]
```

- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | `CONFIRMED` | `REVERSED` | Reason required; reversal > 30 days or high threshold requires `OWNER` (A-13) | Staff with `PAYMENTS_REVERSE` or `OWNER` | Reverse allocations (newest first); post reversing journal entries; deduct wallet or create `REVERSAL_SHORTFALL_RECEIVABLE`; reopen obligations; void savings lots; recalculate lateness; recompute capacity. |

- **As implemented in P3-09** (`lib/services/reversal.service.ts`): one transaction under `lockMembers` (member, recovery payers, the member's guarantors), idempotent per `reversal:{paymentId}` (a reversed payment returns `isReplay`). Reason ≥ 5 characters and step-up (action); the OWNER for payments confirmed > 30 days ago or above `reversalOwnerThreshold` (₦500,000, OQ-27). Order: refuse a savings first deposit with later lots (OWNER `ManualCorrectionTask`, nothing changes); take a wallet credit back from `availableWallet`, first reversing the wallet payments that spent it (newest first); reversing journal entries (`reversal:{paymentId}`, dated today); shortfall entry `reversal-shortfall:{paymentId}` (Dr `REVERSAL_SHORTFALL_RECEIVABLE` / Cr wallet); period balances; allocations `REVERSED`; fees back to `PENDING`; savings lots voided; recovery fundings reversed; statuses and lateness re-derived (no `skipStatusRefresh`); completed loans / e-ajo participants reopened and guarantees held again; `CapacityBreachAlert` when cover got worse; audit `PAYMENT.REVERSED`. Notices are emailed after commit.

### 2.3A Side transitions caused by reversals (P3-09)

| Entity | From | To | When |
|---|---|---|---|
| `Savings` | `ACTIVE` / `MATURED` | `PENDING` | The plan's only deposit was reversed (start/maturity cleared; periods reset and re-dated by the next first deposit) |
| `Savings` | `WITHDRAWN` (`withdrawalKind = RECOVERY`) | `ACTIVE` / `MATURED` | The recovery step that emptied it was reversed |
| `Loan` | `COMPLETED` | `ACTIVE` (then derived) | A repayment of a completed loan was reversed |
| `Loan` | `DISBURSED` / `ACTIVE` / `OVERDUE` | `ACCEPTED` | Its disbursement was reversed (failed payout; schedule removed; only with no repayments, penalties or recovery) |
| `GuaranteeReservation` | `RELEASED` | `CONSENTED` | The loan / e-ajo participation it secured was reopened |
| `EAjoMember` | `COMPLETED` | `ACTIVE` | A contribution was reversed or the payout reversed (group `COMPLETED → ACTIVE` too) |
| `EAjoPayout` | `PAID` | `APPROVED` | Payout reversed (failed transfer) |
| `WalletWithdrawal` | `PAID` | `APPROVED` | Payout reversed (failed transfer): holds the wallet again; can be paid again or marked `FAILED` |
| `Disbursement` | `PAID` | `APPROVED` (withdrawal, e-ajo payout) / `FAILED` (loan) | Disbursement reversal |
| `CapacityBreachAlert`, `ManualCorrectionTask` | `OPEN` | `RESOLVED` | Staff (alerts, `PAYMENTS_REVERSE`) / OWNER (tasks) record what was done |

---

### 2.4 Savings Plan Lifecycle (`SavingsStatus`)

```mermaid
stateDiagram-v2
    [*] --> PENDING: Member subscribes (Rate snapshotted)
    PENDING --> ACTIVE: First deposit confirmed (Sets startDate & maturityDate)
    PENDING --> CANCELLED: No deposit confirmed within 14 days (A-05)
    ACTIVE --> MATURED: Lagos date >= maturityDate
    ACTIVE --> WITHDRAWAL_PENDING: Early withdrawal requested (No lien / guarantee)
    MATURED --> WITHDRAWAL_PENDING: Maturity withdrawal requested (No lien / guarantee)
    WITHDRAWAL_PENDING --> WITHDRAWN: Disbursement confirmed by admin
    WITHDRAWAL_PENDING --> ACTIVE: Early withdrawal payout rejected / cancelled
    WITHDRAWAL_PENDING --> MATURED: Maturity withdrawal payout rejected / cancelled
```

- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | `PENDING` | `ACTIVE` | First deposit confirmed | System (Payment Confirm) | `startDate` = value date; `maturityDate` = `addMonthsClamped(startDate, durationMonths)`; generate schedule for regular savings; create `SavingsLot`. Only one first-deposit receipt may be `SUBMITTED` at a time. |
  | `PENDING` | `CANCELLED` | More than `savingsFirstDepositWindowDays` (14, A-05) Lagos days since subscription and no receipt `SUBMITTED` | Job `runSavingsExpiryJob` (`lib/jobs/savings-expiry.job.ts`) | `cancelledAt`, reason; audit `SAVINGS.PLAN_EXPIRED`; member notified after commit. |
  | `ACTIVE` | `MATURED` | Lagos date >= `maturityDate` | Job `runSavingsMaturityJob` (`lib/jobs/maturity.job.ts`), or inline when the member requests a withdrawal | Accrue up to maturity first; `maturedAt`; audit; notify. No rollover (A-08). |
  | `ACTIVE` / `MATURED` | `WITHDRAWAL_PENDING` | No own loan (`FULL` lien, A-04); principal ≤ unencumbered savings (guarantee reservations); no other withdrawal pending | Member | Kind `EARLY` (before maturity, interest 0) or `MATURITY` (principal + active accruals); amounts frozen on the plan; `Disbursement` (`SAVINGS_PAYOUT`, `REQUESTED`) to the member's primary bank account. Principal leaves lending/guarantee capacity (only `ACTIVE`/`MATURED` count). |
  | `WITHDRAWAL_PENDING` | `WITHDRAWN` | Disbursement `APPROVED` (staff `SAVINGS_PAYOUTS_MANAGE`), then payout confirmed with evidence, value date and bank reference by a different `SAVINGS_PAYOUTS_MANAGE` staff member when two exist (A-19); amounts unchanged since the request | Staff with `SAVINGS_PAYOUTS_MANAGE` (OQ-11) | Early: reverse every active accrual (lots `EARLY_WITHDRAWAL`), post Dr principal / Cr cash. Maturity: Dr principal + interest payable / Cr cash. Disbursement `PAID`; paid to the member's current primary account (approved bank-detail change, P3-02B). |
  | `WITHDRAWAL_PENDING` | `ACTIVE` / `MATURED` | Member cancels (disbursement `REQUESTED` only) or staff reject (`REQUESTED`/`APPROVED`) with a reason | Member / Staff with `SAVINGS_PAYOUTS_MANAGE` | Disbursement `CANCELLED`; plan returns to `MATURED` if the maturity date has passed, else `ACTIVE`; accrual resumes. |

---

### 2.5 Loan Lifecycle (`LoanStatus`)

As implemented in P3-04 (`lib/services/loans.service.ts`). Every transition runs in one transaction that
first takes `lockMembers` on the borrower and the guarantor, then uses `transition()` (conditional update,
`STALE_STATE` on a race).

```mermaid
stateDiagram-v2
    [*] --> PENDING: Member applies (rate/penalty/cap snapshotted; guarantor asked; fee assessed if > 0)
    PENDING --> APPROVED: Admin approves the requested amount and term
    PENDING --> AWAITING_RECONSENT: Admin approves a lower amount or another term (D-10)
    PENDING --> REJECTED: Admin rejects (reason required)
    PENDING --> CANCELLED: Member withdraws the application
    APPROVED --> ACCEPTED: Borrower accepts the offer (PDF evidence)
    AWAITING_RECONSENT --> ACCEPTED: Borrower accepts AND guarantor re-consents (either order)
    APPROVED --> DECLINED: Borrower declines (reason required)
    AWAITING_RECONSENT --> DECLINED: Borrower or guarantor declines the revised terms
    APPROVED --> EXPIRED: Offer not accepted by offerExpiresAt (job)
    AWAITING_RECONSENT --> EXPIRED: Offer not accepted by offerExpiresAt (job)
    APPROVED --> CANCELLED: Guarantor withdraws consent before disbursement
    AWAITING_RECONSENT --> CANCELLED: Guarantor withdraws consent before disbursement
    ACCEPTED --> CANCELLED: Guarantor withdraws consent before disbursement
    ACCEPTED --> ACTIVE: Staff record the disbursement (dual control A-19)
    ACTIVE --> OVERDUE: An unpaid, unshielded instalment reaches due date + 8
    OVERDUE --> ACTIVE: Overdue amounts brought current
    ACTIVE --> COMPLETED: Every instalment's principal, interest and net penalties settled
    OVERDUE --> COMPLETED: Settled (receipt, wallet or early settlement)
    OVERDUE --> DEFAULTED: Recovery (P3-06B)
    DEFAULTED --> COMPLETED: Fully recovered
```

- **Transitions:**
  | From | To | Guard / Prerequisite | Actor | Side Effects |
  |---|---|---|---|---|
  | — | `PENDING` | Active member (not staff), product eligibility, active term rate for the term, named active guarantor whose free capacity covers the support needed (§2.1) | Member | Snapshot rate, penalty %, cap, rate version; `GuaranteeReservation` `PENDING`; `FeeAssessment` if fee > 0. |
  | `PENDING` | `APPROVED` / `AWAITING_RECONSENT` | Guarantee `CONSENTED` for the current `termsVersion`; fee `PAID`/`WAIVED`; amount ≤ requested and ≤ consented; capacity re-checked inside the lock | `LOANS_REVIEW` | Offer (`BorrowerOfferAcceptance` `PENDING`), `offerExpiresAt`; on changed terms bump `termsVersion`, re-snapshot the new term's rate, guarantee → `AWAITING_RECONSENT` holding the new support amount. |
  | `PENDING` | `REJECTED` / `CANCELLED` | Reason (reject) / own application (cancel) | `LOANS_REVIEW` / Member | Release guarantees; waive an unpaid fee (a paid fee is kept, OQ-03); re-allocate reservations. |
  | `APPROVED` | `ACCEPTED` | Offer open, not expired, `termsVersion` matches | Borrower | Evidence PDF. |
  | `AWAITING_RECONSENT` | `ACCEPTED` | Borrower accepted **and** guarantee `CONSENTED` at the new `termsVersion` | Borrower / Guarantor | Evidence PDFs for both decisions. |
  | `APPROVED`/`AWAITING_RECONSENT` | `DECLINED` / `EXPIRED` | Borrower declines, guarantor declines re-consent, or `offerExpiresAt` passed | Borrower / Guarantor / Job | Release guarantees; waive an unpaid fee. |
  | `ACCEPTED` | `ACTIVE` | Offer accepted and guarantee consented at the same `termsVersion`; amount = approved; value date ≤ today and ≥ approval date; bank reference; evidence file; disburser ≠ approver when two eligible staff exist | `LOANS_DISBURSE` | `Disbursement` (`PAID`), journal `LOAN_RECEIVABLE_PRINCIPAL` / `COOPERATIVE_CASH` (key `loan-disbursement:{loanId}`), instalments from `addMonthsClamped(valueDate, k)`. Idempotent replay. |
  | `ACTIVE`/`OVERDUE` | `ACTIVE`/`OVERDUE`/`COMPLETED` | Derived by `refreshLoanAfterPayment()` after every confirmation, rejection and wallet payment | System | Instalment statuses re-derived; completion releases guarantees (the own-savings lock is derived from the status); reservations re-allocated (§2.1). |

- The own-savings lock (D-02) applies in `APPROVED`, `AWAITING_RECONSENT`, `ACCEPTED`, `ACTIVE`, `OVERDUE`,
  `DEFAULTED` (and legacy `DISBURSED`).

---

### 2.6 Obligation Periods (`SavingsPeriod`, `LoanInstalment`, `EAjoContributionPeriod`)

```mermaid
stateDiagram-v2
    [*] --> PENDING: Created with schedule
    PENDING --> IN_REVIEW: Submission uploaded covering period
    IN_REVIEW --> COMPLETED: Confirmed allocation covers balance
    IN_REVIEW --> ONGOING: Confirmed allocation partially covers balance
    IN_REVIEW --> REJECTED: Submission rejected
    PENDING --> OVERDUE: Unpaid after due date + grace (Lagos day +8)
    ONGOING --> OVERDUE: Partial balance unpaid after due date + grace
    OVERDUE --> IN_REVIEW: Late submission uploaded
    OVERDUE --> WAIVED: Admin waives outstanding balance
    ONGOING --> COMPLETED: Subsequent payment clears remaining balance
```

- **Key Transition Rules:**
  - Statuses are **strictly derived** from active payment allocations and current Lagos date.
  - Review shield: While an active submission is `IN_REVIEW`, the period displays "Payment Under Review" and cannot transition to `OVERDUE`.
  - For regular savings, transitioning past Day +8 with an unpaid balance sets `interestForfeited = true` for that period only.
  - **Savings (P3-03):** status precedence `COMPLETED` > `IN_REVIEW` > `OVERDUE` (due date passed) > `REJECTED` > `ONGOING` > `PENDING`, recomputed on submission, confirmation, rejection and by `runSavingsForfeitureJob`. Forfeiture is evaluated from the allocations' **value dates** at the end of day +7; a `SUBMITTED` receipt with `paidOn` ≤ day +7 shields it (A-11) and the rejection triggers the catch-up. Forfeiting marks the period's lots non-interest-bearing and reverses their accruals; a value-date correction restores them and re-posts the reversed accruals back-dated to their original dates (OQ-12).

---

### 2.7 Guarantor Request & Reservation Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING: Borrower names guarantor
    PENDING --> CONSENTED: Guarantor accepts terms
    PENDING --> DECLINED: Guarantor rejects request
    CONSENTED --> AWAITING_RECONSENT: Admin modified loan terms
    AWAITING_RECONSENT --> CONSENTED: Guarantor accepts revised terms
    AWAITING_RECONSENT --> DECLINED: Guarantor rejects revised terms
    CONSENTED --> REPLACED: Admin approves substitute guarantor
    CONSENTED --> RELEASED: Obligation completed or loan cancelled
```

- **Reservation Invariants:**
  - `GuaranteeReservation` is created immediately upon `CONSENTED`.
  - Amount reserved = `max(0, applicantExposure - borrowerStandaloneLimit)`.
  - Reserved amount reduces guarantor's free guarantee capacity.
  - Released only upon: loan full settlement, e-ajo completion, replacement guarantor reservation activation, or application cancellation.
  - P3-04: a guarantee in `AWAITING_RECONSENT` keeps holding its (re-sized) reservation until the guarantor decides; consent and withdrawal are only possible while the loan is not yet disbursed.

---

### 2.8 E-Ajo Group & Member Lifecycle (as implemented in P3-05)

```mermaid
stateDiagram-v2
    [*] --> PENDING: Admin creates group (every slot penalty set)
    PENDING --> ACTIVE: Admin activates (roster, amounts & terms locked; periods + payouts created)
    ACTIVE --> COMPLETED: Every participant COMPLETED or CANCELLED

    state "EAjoMember Lifecycle" as MemberState {
        [*] --> M_PENDING: Member (or staff on their behalf) picks a slot and names a guarantor
        M_PENDING --> M_APPROVED: Admin approves (guarantor CONSENTED, capacity rechecked)
        M_PENDING --> M_REJECTED: Admin rejects with reason, or group activated before approval
        M_PENDING --> M_CANCELLED: Admin cancels before activation
        M_APPROVED --> M_ACTIVE: Group activated
        M_APPROVED --> M_CANCELLED: Admin cancels before activation
        M_ACTIVE --> M_CANCELLED: Admin cancels BEFORE payout approval (contributions → wallet, unpaid late fees deducted if the admin chooses)
        M_ACTIVE --> M_COMPLETED: Payout PAID and every contribution and assessed penalty settled
    }
```

- **Guards & locking:** every roster change takes the group advisory lock (`eajo-group:{id}`) then the member locks (`lockMembers`), and uses `transition()` (conditional `updateMany`). `maxMembersPerSlot` counts PENDING, APPROVED, ACTIVE and COMPLETED participants, so concurrent joins cannot overfill a slot.
- **Rules:**
  - Cancellation is refused once the payout is APPROVED or PAID. While late fees are unpaid it is refused unless the admin chooses to deduct them from the contributions held; the remainder is refunded to the wallet (OQ-18).
  - The early-slot penalty, late-penalty % and cap are snapshotted on the participant at activation.
  - Guarantee reservation: `c × (N − s)` until the payout is PAID, then `min(advance, unpaid contributions)`; RELEASED on rejection, cancellation or completion.

---

### 2.9 E-Ajo Payout Lifecycle (`EAjoPayoutStatus`, as implemented in P3-05)

```mermaid
stateDiagram-v2
    [*] --> NOT_ELIGIBLE: Created at group activation
    NOT_ELIGIBLE --> ELIGIBLE: Payout month reached, months 1..s settled (job or after a confirmation)
    ELIGIBLE --> NOT_ELIGIBLE: A reversal or new penalty undoes the conditions (re-derived)
    NOT_ELIGIBLE --> HELD: Admin hold with reason
    ELIGIBLE --> HELD: Admin hold with reason
    HELD --> NOT_ELIGIBLE: Hold released, then eligibility re-derived immediately
    ELIGIBLE --> APPROVED: EAJO_PAYOUTS_MANAGE approves (eligibility rechecked; EAJO_PAYOUT disbursement created)
    APPROVED --> PAID: Different staff member records value date, bank reference and evidence (dual control A-19)
    NOT_ELIGIBLE --> CANCELLED: Participant cancelled
    ELIGIBLE --> CANCELLED: Participant cancelled
    HELD --> CANCELLED: Participant cancelled
    APPROVED --> FAILED: (P3-09 failed-payout flow; enum value added in P3-05)
    FAILED --> APPROVED: (P3-09)
```

- An EAJO_PAYOUT `Disbursement` is never paid through the generic `disbursePayment` (it refuses with `USE_EAJO_PAYOUT_FLOW`); `recordEAjoPayoutPaid` posts the §2.12/C4 journal and marks the disbursement PAID.

---

### 2.9A Wallet Withdrawal Lifecycle (`WalletWithdrawalStatus`, P3-08)

```mermaid
stateDiagram-v2
    [*] --> REQUESTED: Member asks (step-up; wallet auto-applied first; nothing overdue; no open settlement case; >= minimum; <= availableWallet; verified account snapshotted)
    REQUESTED --> APPROVED: WALLET_WITHDRAWALS_REVIEW approves (step-up; still nothing overdue; wallet covers all holds; WALLET_WITHDRAWAL disbursement created APPROVED)
    APPROVED --> PAID: Different staff member records value date, bank reference and evidence (dual control A-19; step-up); journal posted once
    REQUESTED --> CANCELLED: Member cancels
    REQUESTED --> REJECTED: Staff reject with reason
    APPROVED --> REJECTED: Staff reject with reason (disbursement CANCELLED)
    APPROVED --> FAILED: Staff record that the transfer failed, with reason (disbursement FAILED)
```

| From | To | Guard | Actor | Side effects |
|---|---|---|---|---|
| — | `REQUESTED` | Step-up; active member; no open settlement case (P3-11 hook); amount ≥ `minWalletWithdrawal` (A-15, default ₦1,000) and ≤ `availableWallet`; `applyWallet(AUTO)` runs first and then no loan instalment / e-ajo contribution may be past due with anything outstanding (OQ-19); verified account of the member | Member | Holds the amount (excluded from `availableWallet`); snapshot of the bank account; audit `WALLET.WITHDRAWAL_REQUESTED` |
| `REQUESTED` | `APPROVED` | Step-up; still nothing overdue; ledger wallet ≥ all holds | Staff with `WALLET_WITHDRAWALS_REVIEW` | `Disbursement` (`WALLET_WITHDRAWAL`, `APPROVED`, key `wallet-withdrawal:{id}`); audit |
| `APPROVED` | `PAID` | Step-up; payer ≠ approver when two eligible staff exist, else OWNER flagged `SINGLE_OPERATOR` (A-19); value date between the request date and today; bank reference; evidence uploaded by the payer and unused; ledger wallet ≥ amount | Staff with `WALLET_WITHDRAWALS_REVIEW` | Dr `MEMBER_WALLET_LIABILITY` / Cr `COOPERATIVE_CASH` (key `wallet-withdrawal-paid:{id}`); disbursement `PAID`; hold ends; evidence owned by the member; audit `WALLET.WITHDRAWAL_PAID` |
| `REQUESTED` | `CANCELLED` | Own request | Member | Hold released; audit |
| `REQUESTED` / `APPROVED` | `REJECTED` | Reason (≥ 5 characters) | Staff with `WALLET_WITHDRAWALS_REVIEW` | Hold released; disbursement `CANCELLED` if approved; audit |
| `APPROVED` | `FAILED` | Reason | Staff with `WALLET_WITHDRAWALS_REVIEW` | Hold released; disbursement `FAILED`; nothing was posted; audit |

- Every transition locks the member (`lockMembers`, the same lock as wallet application) and uses `transition()`.
- The generic disbursement flow (`requestDisbursement`, `approveDisbursement`, `disbursePayment`) refuses `WALLET_WITHDRAWAL` with `USE_WALLET_WITHDRAWAL_FLOW`. (The legacy `Transaction` table and its `TransactionStatus` were removed in P5-04.)
- A transfer that fails **after** `PAID` is a disbursement reversal (P3-09, `reverseDisbursement`): the payout journal is reversed, the withdrawal and its disbursement return to `APPROVED` (the hold is back), and a new payment posts under `wallet-withdrawal-paid:{id}:2`.

---

### 2.9B Unidentified Deposit and Bank Reconciliation (P3-10)

```mermaid
stateDiagram-v2
    [*] --> UNMATCHED: RECONCILIATION_MANAGE records a statement credit (evidence, reason); Dr COOPERATIVE_CASH / Cr SUSPENSE_UNIDENTIFIED
    UNMATCHED --> ASSIGNED: Assigned to an active member's wallet or loan / e-ajo / savings plan (reason)
    UNMATCHED --> MATCHED: Matched to the member's SUBMITTED receipt (reason)
    UNMATCHED --> REFUNDED: Refund to the sender recorded (step-up, evidence, reason); Dr SUSPENSE / Cr COOPERATIVE_CASH
    ASSIGNED --> UNMATCHED: Its SUSPENSE_MATCH payment is reversed (P3-09 cascade)
    MATCHED --> UNMATCHED: Its SUSPENSE_MATCH payment is reversed (P3-09 cascade)
```

| From | To | Guard | Side effects |
|---|---|---|---|
| — | `UNMATCHED` | Amount > 0; value date not in the future; bank reference; evidence uploaded by the actor and unused; the same credit (normalised reference + amount + date) not already recorded as a deposit nor confirmed as a receipt | Journal key `suspense-deposit:{id}`; audit `RECONCILIATION.DEPOSIT_RECORDED` |
| `UNMATCHED` | `ASSIGNED` | Active member (role `USER`); target is the member's open loan, active e-ajo participation or `PENDING`/`ACTIVE` savings plan (or the wallet) | Synthetic `PaymentSubmission` (deposit's reference, `paidOn` = value date) confirmed by `confirmPaymentSubmissionInTx` with `Payment.source = SUSPENSE_MATCH`, Dr `SUSPENSE_UNIDENTIFIED` instead of cash; normal allocation order, lateness, lots and e-ajo hooks; audit `RECONCILIATION.DEPOSIT_ASSIGNED` |
| `UNMATCHED` | `MATCHED` | The receipt is `SUBMITTED` and its member active | That receipt is confirmed for the deposit amount on the deposit's value date, funded from suspense (no second cash posting); audit `RECONCILIATION.DEPOSIT_MATCHED` |
| `UNMATCHED` | `REFUNDED` | Step-up; 10-digit account number; transfer date between the deposit date and today; evidence | Journal key `suspense-refund:{id}`; refund details kept on the deposit (OQ-28); audit `RECONCILIATION.DEPOSIT_REFUNDED` (account number masked) |
| `ASSIGNED` / `MATCHED` | `UNMATCHED` | The deposit's payment is reversed (`reversePayment`, P3-09 rules: `PAYMENTS_REVERSE`, step-up, owner above the threshold) | The reversing journal credits `SUSPENSE_UNIDENTIFIED` back; `onSuspenseMatchedPaymentReversed` clears member, payment, matched receipt and resolution fields; audit `RECONCILIATION.DEPOSIT_RETURNED_TO_SUSPENSE`. Re-assigning ignores the reversed receipt in the duplicate check |

- Confirming a receipt in the normal queue is refused (`MATCHES_UNIDENTIFIED_DEPOSIT`) when an unidentified deposit with the same normalised reference, amount and date exists (only the owner's duplicate override passes).
- A reversed `SUSPENSE_MATCH` payment returns its money to suspense (the reversal credits `SUSPENSE_UNIDENTIFIED`) and the deposit goes back to `UNMATCHED`.

**Bank reconciliation:** `OPEN → RECONCILED` (difference zero and every cash entry of the period ticked, or an explanation ≥ 10 characters) or `OPEN → DISCREPANCY` (needs a difference or unticked entries and an explanation); `DISCREPANCY` can be edited and then closed as `RECONCILED`. `RECONCILED` is final. One record per statement date. The page shows the live ledger balance and flags entries back-dated after the record was saved.

### 2.9C Notification delivery (`NotificationStatus`, P4-02)

```mermaid
stateDiagram-v2
    [*] --> PENDING: EMAIL row enqueued (in the business transaction)
    [*] --> DELIVERED: IN_APP row enqueued (visible at once; readAt = user-visible read state)
    PENDING --> SENT: Provider accepted (claim by conditional update; idempotency key notification/<id>)
    PENDING --> FAILED: Provider error / network error (retryable while attemptCount < 5)
    FAILED --> SENT: Retry after back-off 5/10/20/40 min (same row, same key)
    SENT --> DELIVERED: Signed webhook email.delivered
    SENT --> READ: Webhook opened/clicked
    SENT --> FAILED: Webhook bounced/complained/suppressed/failed (retryable = false)
```

- An accepted API call never marks a row `DELIVERED`; only the verified webhook does.
- Each attempt claims the row with `updateMany` on (`status`, `attemptCount`), so two dispatchers never send it twice.
- In-app rows never change `status`; marking read sets `readAt` and only for the recipient's own row.

### 2.9E Scheduled job runs (`JobRunStatus`, P4-04)

```mermaid
stateDiagram-v2
    [*] --> RUNNING: first call for (job, run key); per-run params fixed (prepare)
    RUNNING --> RUNNING: batch done, cursor stored (budget spent → hasMore) / failed call (attempts < 3)
    RUNNING --> SUCCEEDED: job reports no cursor (nothing left for this date)
    RUNNING --> FAILED: 3rd failed call / superseded by a run for a later day
    SUCCEEDED --> RUNNING: forced re-run (force: true; jobs are idempotent)
    FAILED --> RUNNING: forced re-run
```

- A call for a run key that is `SUCCEEDED`/`FAILED` does nothing unless forced.
- Only the lease holder advances a run; the cursor is written after every batch, so a crash loses at most one batch
  of progress, and that batch is idempotent.

### 2.9F Custom and bulk notification campaigns (`NotificationCampaignStatus`, P4-05)

```mermaid
stateDiagram-v2
    [*] --> DISPATCHING: Send now (NOTIFICATIONS_MANAGE; explicit confirmation for large/broad audiences)
    [*] --> SCHEDULED: Schedule campaign (scheduledFor strictly in the future; 0 Notification rows created)
    SCHEDULED --> CANCELLED: Authorised staff cancels before dispatch (conditional update count === 1)
    SCHEDULED --> DISPATCHING: scheduled-campaigns job claims due campaign (scheduledFor <= now, count === 1)
    DISPATCHING --> SENT: Batched per-recipient Notification rows enqueued (dedupeKey per recipient/channel)
    DISPATCHING --> FAILED: Unrecoverable dispatch error (redacted errorMsg)
    DISPATCHING --> DISPATCHING: scheduled-campaigns job resumes an interrupted dispatch (untouched > 30 min, claim on updatedAt)
```

- **Send now vs Schedule:** separate actions (`sendCustomNotificationNowAction`, `scheduleCustomNotificationAction`, `cancelScheduledCampaignAction`).
- **Interrupted dispatch:** a request or job that dies mid-send (timeout, crash) leaves the campaign in `DISPATCHING`; the next `scheduled-campaigns` run after `STALE_DISPATCH_MINUTES` (30) re-expands the audience and enqueues only the missing rows (per-recipient `dedupeKey`), then sets `SENT` with counts read from the `notifications` table.
- **Per-recipient isolation:** campaign status `SENT` means every matched recipient's `Notification` row(s) were enqueued; individual email rows then transition independently through §2.9C (`PENDING → SENT → DELIVERED / FAILED`) and failed emails can be retried individually.

### 2.9D Bank charges and interest (`BankStatementPostingStatus`) — P3-10B, owner decision OQ-30

```mermaid
stateDiagram-v2
    [*] --> PENDING_APPROVAL: RECONCILIATION_MANAGE drafts a statement-only item (evidence, reason)
    PENDING_APPROVAL --> POSTED: OWNER approves (step-up); journal posted on the statement date
    PENDING_APPROVAL --> REJECTED: OWNER rejects (reason)
    PENDING_APPROVAL --> CANCELLED: The drafter or the OWNER withdraws it
    POSTED --> REVERSED: OWNER reverses (step-up, reason); reversing entry dated the reversal day
```

| From | To | Guard | Side effects |
|---|---|---|---|
| — | `PENDING_APPROVAL` | `RECONCILIATION_MANAGE`; amount > 0 (2 decimals); statement date not in the future and **after the latest `RECONCILED` statement date** (A-21); narration; evidence uploaded by the actor and unused; not the same kind + amount + date + normalised bank reference as a pending/posted item (only checked when a reference is given) | Nothing posted; evidence bound; audit `RECONCILIATION.BANK_POSTING_DRAFTED` |
| `PENDING_APPROVAL` | `POSTED` | `OWNER` + step-up; date still after the latest `RECONCILED` statement date | `BANK_CHARGE`: Dr `BANK_CHARGES_EXPENSE` / Cr `COOPERATIVE_CASH`; `BANK_INTEREST`: Dr `COOPERATIVE_CASH` / Cr `BANK_INTEREST_INCOME`; key `bank-statement-posting:{id}`, dated `valueDate`; audit `RECONCILIATION.BANK_POSTING_APPROVED` (`ownDraft` when the owner drafted it) |
| `PENDING_APPROVAL` | `REJECTED` | `OWNER`; reason ≥ 5 characters | Audit `RECONCILIATION.BANK_POSTING_REJECTED` |
| `PENDING_APPROVAL` | `CANCELLED` | The drafter or the `OWNER` | Audit `RECONCILIATION.BANK_POSTING_CANCELLED` |
| `POSTED` | `REVERSED` | `OWNER` + step-up; reason ≥ 5 characters; today after the latest `RECONCILED` statement date | `reverseJournalEntry` dated today, key `bank-statement-posting-reversal:{id}`; audit `RECONCILIATION.BANK_POSTING_REVERSED` |

- Posted items appear in the reconciliation cash list (category "Bank charge" / "Bank interest", reference `BSP-…`) and can be ticked; drafts are listed on the reconciliation but are not in the ledger.

---

### 2.10 Recovery Case Lifecycle (`RecoveryCaseStatus`) — as implemented in P3-06B

```mermaid
stateDiagram-v2
    [*] --> ELIGIBLE: Day +15, outstanding, no receipt in review (scheduler, idempotent)
    CLOSED_PAID --> ELIGIBLE: Overdue again on day +15 (e.g. after a reversal) — REOPENED
    ELIGIBLE --> NOTICE_ISSUED: Staff issues final notice (RECOVERY_MANAGE); deadline = today + finalNoticeDays
    NOTICE_ISSUED --> READY_FOR_EXECUTION: Scheduler, day after the deadline, no receipt in review
    READY_FOR_EXECUTION --> EXECUTED: Approved attempt recovered part (RECOVERY_EXECUTE + step-up + dual control)
    EXECUTED --> EXECUTED: Next attempt (new approval, attempt n+1)
    ELIGIBLE --> ON_HOLD: Hold (reason, optional until-date)
    NOTICE_ISSUED --> ON_HOLD
    READY_FOR_EXECUTION --> ON_HOLD
    EXECUTED --> ON_HOLD
    ON_HOLD --> ELIGIBLE: Release / until-date passed (back to statusBeforeHold)
    ON_HOLD --> NOTICE_ISSUED
    ON_HOLD --> READY_FOR_EXECUTION
    ON_HOLD --> EXECUTED
    ELIGIBLE --> CLOSED_PAID: Obligation settled (any payment path, automatic)
    NOTICE_ISSUED --> CLOSED_PAID
    READY_FOR_EXECUTION --> CLOSED_PAID: Execution recovered everything
    EXECUTED --> CLOSED_PAID
    ON_HOLD --> CLOSED_PAID
    ELIGIBLE --> CLOSED_WAIVED: Waiver leaves nothing due (PENALTY_WAIVE)
    EXECUTED --> CLOSED_WAIVED
    READY_FOR_EXECUTION --> CLOSED_WRITTEN_OFF: OWNER write-off (step-up, reason)
    ELIGIBLE --> CLOSED_WRITTEN_OFF
    NOTICE_ISSUED --> CLOSED_WRITTEN_OFF
    EXECUTED --> CLOSED_WRITTEN_OFF
    ON_HOLD --> CLOSED_WRITTEN_OFF
```

- Every transition is a conditional update (`transition()`), under the borrower's (and guarantor's) member lock, and writes a `RecoveryAction` row and an audit event.
- **Paused:** a case never advances while a receipt for its obligation is in review (`SUBMITTED`), or while `ON_HOLD`; execution is refused in both cases.
- `CLOSED_WRITTEN_OFF`: OWNER-only write-off of everything still due (OQ-19 option a); refused while a receipt is in review and, for e-ajo, before the payout. A written-off case is never reopened.
- `closeSettledRecoveryCases` runs at the end of every loan/e-ajo `recalculateLatenessInTx`, so confirmations, wallet payments, reversals and waivers close settled cases.
- **Waterfall Order (per execution):**
  1. Debtor's available wallet credit
  2. Debtor's savings principal not reserved for other members' guarantees (matured plans first, then the newest active lots; lots of plans before maturity lose their accrued interest, OQ-20). For an e-ajo obligation, savings locked for the member's own loan are not used (OQ-21).
  3. Only when step 2 is exhausted and the approver ticks the separate confirmation: the guarantor's savings, up to the reservation of this loan/participation and never touching their other reservations. E-ajo: only after the payout was paid (OQ-21).
  Within each step: penalties → interest → principal (contribution).

---

### 2.11 Member Settlement Case Lifecycle (`SettlementCaseStatus`) — as implemented in P3-11

```mermaid
stateDiagram-v2
    [*] --> OPEN: SETTLEMENTS_MANAGE or OWNER, step-up (account frozen, sessions revoked, open withdrawals rejected)
    OPEN --> AWAITING_CLAIM: Waiting for claim documents
    OPEN --> COMPUTED: Figures computed (no money moves)
    AWAITING_CLAIM --> COMPUTED: Figures computed
    COMPUTED --> COMPUTED: Recomputed
    COMPUTED --> APPROVED: OWNER, step-up, no blockers, figures unchanged (money moves)
    APPROVED --> PAYING: Payees verified and total 100% (net > 0)
    APPROVED --> CLOSED: Nothing payable and nothing left to clear
    PAYING --> CLOSED: Every payee paid and nothing left to clear
    OPEN --> CANCELLED: OWNER, step-up (opened in error)
    AWAITING_CLAIM --> CANCELLED: OWNER, step-up
    COMPUTED --> CANCELLED: OWNER, step-up
```

| From | To | Who / guard | Effect |
|---|---|---|---|
| — | `OPEN` | `SETTLEMENTS_MANAGE` or OWNER + step-up; USER member; no other non-cancelled case; event date not in the future | Freezes the account (`isActive = false`, `DECEASED`/`EXITED`/`OTHER`, `sessionVersion + 1`, sessions revoked); rejects `REQUESTED`/`APPROVED` wallet withdrawals; re-runs lateness (accruals on/after the event date reversed, `SETTLEMENT_EVENT_DATE`); staff notice `SETTLEMENT_CASE_ACTION` |
| `OPEN` | `AWAITING_CLAIM` | `SETTLEMENTS_MANAGE` | none |
| `OPEN`/`AWAITING_CLAIM`/`COMPUTED` | `COMPUTED` | `SETTLEMENTS_MANAGE` | Lateness refreshed; savings matured/accrued up to the event date; summary and blockers stored |
| `COMPUTED` | `APPROVED` | OWNER + step-up; recomputed summary equal to the stored one and to `expectedNet` (`STALE_SUMMARY`); no blockers (`SETTLEMENT_BLOCKED`) | Savings → wallet, e-ajo before payout cancelled to the wallet, wallet pays loans / e-ajo after payout / fees, rest → `MEMBER_SETTLEMENT_PAYABLE`; `netAmount` fixed |
| `APPROVED` | `PAYING` | `SETTLEMENTS_MANAGE`; net > 0; active payees verified and total 100% | One `MEMBER_SETTLEMENT` `Disbursement` (`APPROVED`) per payee |
| `PAYING` (per payee) | payee `PAID` | `SETTLEMENTS_MANAGE` + step-up; dual control against the approving owner (A-19); evidence, bank reference, value date between approval and today | `settlement-payout:{payeeId}` posted once; disbursement `PAID`; evidence stored as `PAYOUT_EVIDENCE` |
| `APPROVED`/`PAYING` | `CLOSED` | `SETTLEMENTS_MANAGE`; `getClosingBlockers` empty (payees paid, payable zero, no loan/e-ajo/fee owed, no guarantee held, wallet empty, no open savings, no receipt in review) | Account stays deactivated; the case keeps blocking new products and reactivation |
| `OPEN`/`AWAITING_CLAIM`/`COMPUTED` | `CANCELLED` | OWNER + step-up | Account restored to its state before the case; lateness re-run so penalties catch up |

- **Blockers to approval:** savings withdrawal pending, wallet holds, e-ajo payout in progress or penalties larger than
  contributions held, loan applications not yet disbursed, receipts in review, other open disbursements, guarantees the
  member still gives (§2.7; the guaranteed member must replace the guarantor or settle first).
- **Shortfall:** obligations not covered by the member's money stay owed and follow recovery cases; recovering them from a
  guarantor needs the OWNER (`SETTLEMENT_GUARANTOR_OWNER_ONLY`), or the OWNER writes them off. The case cannot close until then.
- `deactivateUserAction` refuses reasons `DECEASED`/`EXITED` for members (`SETTLEMENT_CASE_REQUIRED`): those go through a case.
  `reactivateUserAction` is refused while a case exists.

---

### 2.12 Policy Update Draft Lifecycle (`PolicyUpdateStatus`) — as implemented in P4-07

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Loan or savings rate / penalty change recorded (advisory-locked append)
    DRAFT --> DRAFT: Additional rate change appended, or copy edited (POLICY_NOTICES_MANAGE)
    DRAFT --> SENT: Explicit admin send with confirmation (POLICY_NOTICES_MANAGE)
    DRAFT --> DISCARDED: Explicit admin discard (POLICY_NOTICES_MANAGE)
```

| From | To | Who / guard | Effect |
|---|---|---|---|
| — | `DRAFT` | Any `LOAN_SETTINGS_MANAGE` or `SAVINGS_MANAGE` rate/penalty change | Creates open draft (if none exists) under `pg_advisory_xact_lock`; generates plain-text copy + escaped HTML; audits `POLICY_NOTICE.DRAFTED`. Never sends automatically. |
| `DRAFT` | `DRAFT` | Rate change append, or `POLICY_NOTICES_MANAGE` edit (`expectedUpdatedAt` optimistic check) | Appends change line (preserving manual edits if `editedAt` is set) or saves edited title/body/template; audits `POLICY_NOTICE.DRAFTED` / `POLICY_NOTICE.UPDATED`. |
| `DRAFT` | `SENT` | `POLICY_NOTICES_MANAGE`, `confirmed: true`, non-empty active-member audience, matching `expectedRecipientCount`, conditional `updateMany(status = DRAFT)` | Dispatches 1 email (`policy-update` template) + 1 in-app `POLICY_UPDATE` notification per active member via P4-05 `sendBulkMemberNotification` with `eventDedupeKey: policy-update:<draftId>` (staff and inactive accounts excluded); links `campaignId`, records `sentAt`/`sentById`/`recipientCount`, audits `POLICY_NOTICE.SENT`. |
| `DRAFT` | `DISCARDED` | `POLICY_NOTICES_MANAGE`, conditional `updateMany(status = DRAFT)` | Closes draft without sending; records `discardedAt`/`discardedById`/`discardReason`; audits `POLICY_NOTICE.DISCARDED`. Subsequent rate changes open a new `DRAFT`. |


