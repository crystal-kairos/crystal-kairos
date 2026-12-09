# Importing existing members (P5-04)

Use this once, before launch, to bring the cooperative's existing members (and the money it holds for
them) into the app. The import is **dry-run by default**, only the **OWNER** can apply it, it applies
**exactly the files that were reviewed**, and running it again never creates anything twice.

What it brings in (owner decision pending, ASSUMPTION OQ-38 in `docs/decisions/open-questions.md`; the owners
decide it after all development waves and **before go-live** — do not apply a real import until they have):

- **Members**: name, email, phone, optional date of birth, gender, address, occupation, membership
  number, old membership number and join date. They are created as **approved members without a password**; nobody is
  emailed until you choose to send the "set your password" emails.
- **Wallet opening balances**: money the cooperative holds for a member is credited to their wallet.
  The member then pays into new savings plans, loans or e-ajo from the wallet.
- **Not imported**: running savings plans, outstanding loans, e-ajo positions. Settle them offline or
  ask for a product-specific import (OQ-38). Receipts are never turned into confirmed deposits.

## 1. Prepare the files

Plain **UTF-8 CSV**, comma-separated, first row = column names (any order). Quote a value that
contains a comma: `"12 Allen Ave, Ikeja"`. Dates are `YYYY-MM-DD`. Amounts are plain numbers with at
most two decimals (`15000.50` — no commas, no `₦`). In Excel use *Save As → CSV UTF-8*, and format the
phone column as **Text** first so the leading `0` survives.

**Keep the files private.** Store them outside the project folder (or in the git-ignored `.import/`
folder); the script refuses any other location inside the project, so they can never land in
`public/` or in Git. Delete them when the import is finished and reconciled.

### `members.csv`

| Column | Required | Notes |
|---|---|---|
| `source_row_id` | yes | Your own unique ID for the row (e.g. the ledger book number `LB-0042`). Letters, digits, `. _ : / -`, max 64. **Never change it** once imported — it is how re-runs recognise the row. |
| `full_name` | yes | 2–120 characters. |
| `email` | yes | Used to sign in; must not already exist in the app (members or staff). |
| `phone_number` | yes | `080…` (11 digits) or `+234…`; must be unique. |
| `date_of_birth` | no | Past date. |
| `gender` | no | `MALE` or `FEMALE`. |
| `address`, `occupation` | no | Free text. |
| `membership_number` | no | `CK-000123`; empty = next free number. |
| `legacy_membership_number` | no | Optional old membership number from previous society records (trimmed, unique across members case-insensitively, max 64 characters). Stored on `Membership.legacyMembershipNumber` for tracing alongside the new number. |
| `joined_on` | no | Becomes the membership approval date. |

### `balances.csv` (optional)

| Column | Required | Notes |
|---|---|---|
| `source_row_id` | yes | Unique per balance line; never change it. |
| `member_source_row_id` | yes | The member's `source_row_id` in `members.csv`. |
| `balance_type` | yes | `WALLET` (the only type supported, OQ-38). |
| `amount` | yes | > 0, at most ₦100,000,000 per line. |
| `as_of` | yes | Cut-over date of the balance (not in the future). The journal entry is dated on it. |
| `note` | no | Shown in the journal entry description (e.g. "ledger page 4"). |

## 2. Dry run (writes nothing)

Point `DATABASE_URL` at the target database (production only when you really import).

```bash
pnpm import:members --source ledger-book-2026 --members /secure/members.csv --balances /secure/balances.csv --report /secure/import-report.json
```

`--source` is a label for where the records come from (lower case, e.g. `ledger-book-2026`); keep it
the same for every run of the same data. The dry run prints:

- rows read, to create, already imported, with problems;
- **source totals** (sum of the balances file) and the totals this run would post;
- every problem with its file, line and source row: invalid fields, duplicates inside the file,
  emails/phones/membership numbers that already exist in the app, staff emails (staff are never
  members, D-15), balance lines whose member row is missing or invalid;
- when there are no problems, the **approval hash** of these exact files.

Fix problems in the source files and run the dry run again until it reports none. Compare the source
totals with the paper records / accountant's figures before approving.

## 3. Apply (OWNER only)

```bash
pnpm import:members --source ledger-book-2026 --members /secure/members.csv --balances /secure/balances.csv --apply --approve <approval hash> --owner-email <owner email>
```

The apply step re-runs the dry run and refuses if any problem appears or if the files differ in any
byte from the approved ones (`APPROVAL_MISMATCH`). It then creates each member and posts each opening
balance as its own journal entry:

| Debit | Credit | Key |
|---|---|---|
| `OPENING_BALANCE_EQUITY` | `MEMBER_WALLET_LIABILITY` (the member) | `opening-balance:{source}:{source_row_id}` |

posted by the OWNER, dated `as_of`. Every created record is stored in `imported_records` with its
source row, the run in `import_batches`, and audit events `IMPORT.MEMBER_CREATED`,
`IMPORT.OPENING_BALANCE_POSTED` and `IMPORT.BATCH_APPLIED` are written. At the end it compares the
balances file with the ledger and lists every difference.

**Interrupted?** Run the same command again: rows already imported are skipped.
**More rows later?** Add them to the files (keep the existing rows and IDs), dry-run, approve the new
hash and apply; only the new rows are written.

## 4. Reconcile

```bash
pnpm reconcile:ledger --source ledger-book-2026 --balances /secure/balances.csv
pnpm invariants:check
```

`reconcile:ledger` prints the trial balance, checks every journal entry balances, shows the
`OPENING_BALANCE_EQUITY` balance and lists each difference between the file and the ledger
(`NOT_IMPORTED`, `AMOUNT_DIFFERS`, `REVERSED`, `NOT_IN_FILE`). Exit code 1 means something differs.

**Opening cash (accountant).** The import posts only the members' side. The cooperative's bank
balance on the cut-over date still needs its own entry (Dr `COOPERATIVE_CASH` / Cr
`OPENING_BALANCE_EQUITY`); it is not built yet (OQ-38). Until then `OPENING_BALANCE_EQUITY` shows a
debit balance equal to the imported wallets.

**Correcting a wrong balance.** Do not edit the file and re-import under the same `source_row_id`
(it is skipped). Ask a developer for a reversing journal entry, or post the difference as a new line
with a new `source_row_id` and a note explaining it.

## 5. Invite the members

When you are ready for members to sign in:

```bash
pnpm import:members --source ledger-book-2026 --send-activation --owner-email <owner email>
```

Each imported member who has not set a password yet gets the "account created — set your password"
email (template *member-account-created*). Running it again re-sends to those still not active.

## 6. Clean-up

- Delete the CSV files and the report from wherever you stored them.
- The legacy prototype tables that P5-04 removed from the app were moved to the `legacy_archive`
  database schema, not deleted. After launch, when nobody needs them, the owner can remove them with
  `DROP SCHEMA legacy_archive CASCADE;` (back up first — see `backup-restore.md`).
