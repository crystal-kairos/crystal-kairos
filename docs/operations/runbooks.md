# Operational runbooks (P5-05)

Step-by-step procedures for the money cases staff handle less often. Each one is done **in the
app**, never in the database. Every step is audited (Activity log). Rules that apply to all:

- **Step-up**: sensitive actions ask for your authenticator code again.
- **Dual control (A-19)**: the second step must be done by a *different* staff member; only the
  OWNER may do both, and only when no other active eligible staff member exists (flagged
  `SINGLE_OPERATOR` in the audit log).
- Write reasons for the member and the auditor: what happened, the evidence, the bank reference.

Related: receipts (`payment-review.md`), reconciliation (`payment-reconciliation.md`), incidents
and account security (`incident-response.md`), member import (`member-import.md`).

---

## 1. Unidentified deposit

A credit on the bank statement that no member has uploaded a receipt for.
Permission: `RECONCILIATION_MANAGE`. Page: Reconciliation → **Unidentified deposits**.

1. **Record** it the day you see it: statement date, amount, bank reference, the sender name and
   narration from the statement, a statement extract as evidence.
2. **Find the owner**: the page suggests receipts with the same amount/date/reference. Ask staff,
   check the narration against member names, membership numbers and phone numbers.
3. Then exactly one of:
   - **Match** to the member's pending receipt (the receipt is confirmed from suspense);
   - **Assign** to the member, choosing what it pays (or their wallet), with the evidence of who
     sent it;
   - **Refund**: only for money that is not a member's (OQ-28). Make the transfer back from the
     bank first, then record the refund with the transfer evidence.
4. Deposits older than 7 days are flagged on the dashboard and to `RECONCILIATION_MANAGE` staff.
   Do not leave them: suspense is money the cooperative owes to someone.
5. Wrong assignment → reverse the payment (section 2); the deposit returns to `UNMATCHED`.

## 2. Reversal (payment or payout)

For a confirmed payment or a recorded payout that should not stand (wrong member, wrong amount,
receipt later found fake, transfer bounced). Permission: `PAYMENTS_REVERSE` + step-up. The **OWNER**
must do it when the payment is more than 30 days old or above ₦500,000 (A-13).
Page: **Reversals** (`/admin/reversals`).

1. Find the payment (search by payment/receipt number, member, reference). Read the **preview**:
   what will be undone (allocations, penalties re-assessed, savings lots voided, loans or e-ajo
   reopened, guarantees held again, recovery payers refunded) and any **shortfall** (money the
   member had already spent from a wallet credit — it becomes a receivable).
2. Enter the reason (evidence, statement reference) and confirm with step-up.
3. Afterwards check `/admin/reversals`:
   - **Capacity alerts** — a guarantee or loan cover is now short; decide with the borrower and
     guarantor, then resolve the alert with a note;
   - **Manual-correction tasks** (OWNER) — cases the app will not undo automatically (e.g. a plan's
     first deposit when later deposits exist). Do not work around them; contact the developer.
4. The member (and affected guarantors) get a notice automatically.
5. If the right payment should now be recorded: the member re-uploads the receipt, or assign the
   deposit again.

Not supported yet (the app refuses): reversing savings payouts, settlement payouts, deposits into a
plan being paid out, and a loan disbursement once the loan has any repayment.

## 3. Recovery case (overdue loan instalment or e-ajo month)

Cases open automatically on **day +15** after the due date (daily job) when nothing covers the
debt and no receipt is in review. Page: **Recovery** (`/admin/recovery`).

1. **Review** (`RECOVERY_MANAGE`): contact the member first. A receipt in review pauses the case;
   any payment that settles the debt closes it as paid automatically.
2. **Hold** (`RECOVERY_MANAGE`) with a reason and date if there is an agreement (e.g. salary date).
3. **Waive penalties** (`PENALTY_WAIVE`) only with a documented reason.
4. **Final notice** (`RECOVERY_MANAGE`): sends the notice to the debtor (and guarantor when the
   guarantor stage may apply). The case becomes **ready for execution** after 7 days
   (`finalNoticeDays`).
5. **Execute** (`RECOVERY_EXECUTE` + step-up, a **different** person from the one who issued the
   notice): takes, in order, the debtor's available wallet, then the debtor's free savings, then the
   guarantor's pledged savings. Held wallet-withdrawal money is never taken. For a member in a
   settlement case the guarantor stage needs the OWNER.
6. What is still due after execution stays on the case. **Write-off** (OWNER + step-up) only when
   the cooperative decides the rest cannot be recovered; written-off amounts stop counting as owed.
7. Guarantors whose savings paid are shown the usage record; the app does not collect what the
   borrower owes the guarantor (OQ-22).

## 4. Death or exit settlement

When a member dies or leaves. Permission: `SETTLEMENTS_MANAGE`; figures approved by the OWNER.
Page: **Settlements** (`/admin/settlements`).

1. **Open** the case with the event date and kind (death/exit). Opening **freezes** the account:
   the member is signed out, open wallet withdrawals are rejected, no new products or payouts, and
   no penalty accrues on or after the event date (A-16).
2. Log every contact with the family/next of kin (**Contacts**), upload the documents (death
   certificate, letters of administration, exit letter) — views of these are access-logged.
   Use **Awaiting claim** while waiting for documents.
3. **Compute**: the app shows savings (interest to the event date), wallet, e-ajo position, loans
   (future interest owed in full, OQ-32) and what is still blocking. Resolve blockers (receipts in
   review, open recovery cases) first.
4. **Payees**: add verified payees with a share in percent (totals 100%); the payee's account name
   must match (OQ-36).
5. **Approve** (OWNER + step-up): moves the money — savings to the wallet, wallet applied to debts,
   the rest to the settlement payable.
6. **Pay** each payee from the bank, then record it with the transfer evidence (dual control
   against the approving owner).
7. **Close** when all payees are paid. Money arriving after approval blocks closing (OQ-34): contact
   the developer — a second approval is not built yet.
8. **Cancel** (OWNER) if the case was opened by mistake.

Not supported yet: reversing a settlement payout; notices to the member/next of kin (contact them
offline and log it).

## 5. Account-security procedures

Resetting a locked-out staff member's MFA, unlocking an account, and handling a compromised account
are in `incident-response.md` (sections 4–6).
