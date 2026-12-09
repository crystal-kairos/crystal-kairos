# Payment reconciliation (P5-05)

Payments happen offline: members transfer to the cooperative's bank account (one account, OQ-29)
and upload a receipt; staff confirm it against the bank statement. Reconciliation proves that the
app's cash ledger (`COOPERATIVE_CASH`) and the bank statement agree, and that every credit on the
statement belongs to someone. Permission: `RECONCILIATION_MANAGE` (bank-charge/interest postings are
approved by the OWNER).

Pages: **Reconciliation** (`/admin/reconciliation`), **Unidentified deposits**
(`/admin/reconciliation/unidentified`), **Bank charges and interest**
(`/admin/reconciliation/bank-postings`), receipt queue **Payments** (`/admin/verification`).
Receipt review itself is in `payment-review.md`.

## Daily (10–15 minutes, every working day)

1. Download yesterday's statement (or today's so far) from the bank.
2. **Payments** queue: confirm or reject receipts with credits on the statement (`payment-review.md`).
   The **value date** is the day the credit appears on the statement.
3. For every **credit on the statement with no receipt** (and no receipt waiting in the queue):
   **Unidentified deposits → Record deposit** (date, amount, the bank's reference and narration,
   a statement extract as evidence). Recording posts Dr cash / Cr suspense, so the ledger now has
   the money even though nobody owns it yet.
4. For every **debit on the statement**: check it is a payout recorded in the app (loan disbursement,
   savings or e-ajo payout, wallet withdrawal, settlement payout — each has its reference and
   evidence) or a bank charge (record it, see "Monthly"). A debit you cannot explain is an
   incident: see `incident-response.md` → "Suspected unauthorised transaction".
5. Check the dashboard notices: receipts waiting more than 48 hours, deposits unmatched for more
   than 7 days (`unidentifiedDepositAlertDays`).

## Clearing unidentified deposits

Each deposit leaves suspense **exactly once**:

| Situation | Action | Effect |
|---|---|---|
| A member's receipt for it is now in the queue | **Match** to that receipt | Receipt confirmed, funded from suspense (`SUSPENSE_MATCH`); the duplicate check stops a second confirmation of the same credit |
| You know which member sent it, no receipt | **Assign** to the member (and what it pays, or their wallet), with your evidence (call note, member's message) | Same as a confirmed receipt: allocations, lateness, notices |
| A stranger sent it by mistake | Refund **offline** from the bank, then **Refund** on the deposit with the transfer evidence (OQ-28) | Dr suspense / Cr cash |

A normal receipt confirmation is refused (`MATCHES_UNIDENTIFIED_DEPOSIT`) when a recorded deposit
has the same reference, amount and date — match it to the deposit instead, so the credit is not
counted twice. If an assignment was wrong, **reverse** the resulting payment (Reversals); the deposit
returns to `UNMATCHED` and can be assigned again.

## Statement reconciliation (at least weekly; always at month end)

1. **Reconciliation → New reconciliation**: statement date and the **closing balance** on the
   statement. The period starts the day after the previous reconciliation.
2. The page lists every cash ledger entry in the period. **Tick** each one you find on the
   statement. Compare the ledger balance with the statement balance.
3. Differences, usually:
   - a credit not yet recorded → record it as an unidentified deposit (or confirm its receipt);
   - a receipt confirmed with the wrong amount or value date → reverse it / correct the value date
     (`payment-review.md`); never edit history;
   - bank charges or interest not yet posted → draft a bank posting (below);
   - a payout recorded in the app but not yet on the statement (timing) → leave it unticked and
     explain.
4. **Close**: **Reconciled** when the difference is zero and everything is ticked (or explain any
   remaining timing items); **Discrepancy** with a description when something is still being
   investigated — close it as Reconciled later.
5. Once a statement date is **Reconciled**, nothing can be posted on or before it (A-21): late
   corrections are dated after it. Choose the date carefully.
6. **Export** (`/api/admin/reconciliation/export`, CSV) for the accountant: confirmed payments,
   payouts, deposits and postings for the period. The file is personal data: store it with the
   accountant's working papers, not in email threads.

## Monthly (month end)

1. **Bank charges and interest** (OQ-30): staff with `RECONCILIATION_MANAGE` draft a posting per
   statement line (charge or interest, amount, statement date, statement extract). The OWNER approves
   (step-up) — it posts Dr `BANK_CHARGES_EXPENSE` / Cr cash, or Dr cash / Cr `BANK_INTEREST_INCOME`.
   A wrong posting is reversed by the OWNER (step-up), never edited.
2. Reconcile the last statement date of the month (above) and close it as **Reconciled**.
3. From a trusted machine, run `pnpm reconcile:ledger` against production and give the trial
   balance with the export to the accountant. The output names no members unless an import file is
   compared; still keep it private.
4. Check System health and `pnpm invariants:check` (read-only) are clean.

## Correcting a mistaken posting — always by reversal

History is never edited or deleted. Every correction is a new, audited entry:

| Mistake | Correction |
|---|---|
| Receipt confirmed for the wrong member, product, or amount | **Reversal** of the payment (`PAYMENTS_REVERSE`, step-up; OWNER for > 30 days old or > ₦500,000) — see `runbooks.md`. Then confirm the right receipt / assign the deposit again. |
| Right payment, wrong value date | **Correct value date** on the payment (reason required; the original journal date is kept and the audit records old and new date, OQ-24). Penalties, forfeiture and interest are recalculated. |
| Payout recorded but the transfer bounced back | Payout **reversal** (`reverseDisbursement`); the money returns and the request is open again. |
| Deposit assigned to the wrong member | Reverse the resulting payment; the deposit returns to `UNMATCHED`. |
| Bank charge posted twice / wrong amount | OWNER reverses the bank posting; draft the right one. |
| Anything else (e.g. reversing a plan's first deposit when other deposits exist) | The app refuses and raises an **OWNER manual-correction task** on `/admin/reversals`. Do not work around it in the database: contact the developer. |

Never fix money with SQL, `prisma studio` or the Cloudinary console. `pnpm invariants:check` and the
reconciliation will find it, and the audit trail will not explain it.
