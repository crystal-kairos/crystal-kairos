# Payment review — operations guide (P3-07)

How staff review member receipts and money going out. Written for the cooperative's admins.

## Where

- **Payments** (`/admin/verification`) — every receipt members upload: savings deposits, loan
  repayments and fees, e-ajo contributions and wallet top-ups. Oldest first.
- **Payouts** (`/admin/disbursements`) — money waiting to go out: loans accepted but not yet paid,
  and savings or e-ajo payouts that were requested or approved. Each row links to the page where
  you act.

You only see receipts you are allowed to review:

| Receipt for | Permission needed |
|---|---|
| Savings | `SAVINGS_PAYMENTS_REVIEW` |
| Loan repayment, loan fee | `LOANS_REVIEW` |
| E-ajo contribution | `EAJO_PAYMENTS_REVIEW` |
| Wallet top-up | `TRANSACTIONS_REVIEW` |
| Any of the above | `TRANSACTIONS_REVIEW` (general reviewer) or the owner |

## Reviewing a receipt

1. Open **Payments**. Filter by product, search by member name, membership number, receipt number
   or bank reference, or show only receipts **waiting over 48 hours** (the review target; the
   setting is `paymentReviewSlaHours`).
2. Press **Review**. Open the receipt and find the credit on the cooperative's bank statement.
3. **Confirm**: enter the amount that actually arrived and the **value date** — the day the money
   reached the account. It defaults to the date the member says they paid; if you change it,
   say why (for example "statement shows 3 Dec"). Late penalties, savings interest and
   forfeiture are worked out from the value date, not from today.
4. **Reject**: give a reason the member can act on ("the amount on the receipt does not match the
   statement"). The member uploads a new receipt; the old one and your reason stay on record and
   are shown next to the new upload.

What the queue tells you:

- **Waiting …** — how long the receipt has been in the queue; amber after 48 hours.
- **Possible duplicate** — another receipt with the same file, or the same bank reference
  (spaces, case and punctuation ignored), amount and date. If the other one is already confirmed,
  confirming this one is **blocked**; only the owner can override, after checking the statement.
- **Replaces rejected receipt** — the earlier rejection(s) and their reasons.
- **Shield note** — while a receipt waits, the member is not charged late penalties or savings
  forfeiture from the date they say they paid. Rejecting lifts that protection and charges any
  missed days.

Rules the system enforces: a receipt is confirmed or rejected **once** (if two people act at the
same time, the second gets "already reviewed — refresh"); nobody reviews their own receipt; the
reviewer recorded is always the signed-in staff member.

## Correcting a value date after confirmation

**Payments → Recently confirmed → Correct value date.** Enter the date the bank statement shows
and a reason. The payment, its savings deposits and their interest move to the new date, and
late penalties and forfeiture are recalculated. Limits:

- the new date cannot be in the future; moving it by more than 30 days needs the owner;
- a payment that **started a savings plan** cannot be corrected here (its date is the plan's start
  and maturity date) — it has to be reversed and confirmed again (reversals arrive in P3-09);
- the receipt's ledger entry keeps its original date (owner decision OQ-24: the audit record keeps the old date, the new date and the reason).

## Money going out and two-person control

Loan disbursements, savings payouts and e-ajo payouts are separate operations, each with its own
permission (`LOANS_DISBURSE`, `SAVINGS_PAYOUTS_MANAGE`, `EAJO_PAYOUTS_MANAGE`). Only staff with
that permission see the member's full account number.

Two different people approve and pay (owner decision for wave 3, A-19). The person who approved
cannot also record the payment while another active staff member holds the permission. Only the
owner may do both, and only when no second eligible staff member exists; that action is recorded
as a single-operator override. Deactivated staff never count as the second person.

## What staff can and cannot create (OQ-23)

Staff **can** enrol a member on their behalf (for members without a phone) from the member's
page: **Enrol in savings plan** and **Apply for e-ajo**. These follow exactly the same rules as the
member's own action — the plan waits for its first deposit, the e-ajo application needs the
guarantor's consent and approval.

Staff **cannot** create a loan directly (a loan always starts as the member's own application) or
record a payment for a member (members upload receipts; staff review them). Creating a member
account for an existing cooperative member (migration) still works from **Members → New member**.

## Jobs

`runReviewSlaJob` (`lib/jobs/review-sla.job.ts`) writes one `PAYMENT.REVIEW_SLA_BREACHED` audit
event per receipt that passes the 48-hour target. It is idempotent; P4-04 schedules it, and P4-02
can use it to remind staff.
