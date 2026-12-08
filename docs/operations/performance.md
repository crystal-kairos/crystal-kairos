# Query performance and pagination (P5-03)

How list queries are paged, which indexes serve them, how they were measured, and how to repeat the
measurement after a schema or query change.

## Rules for every list query

1. **Page on the server.** Lists that grow with members or time (members, loans, savings plans, audit events,
   notifications, receipts, payments, withdrawals, campaigns, policy drafts) are paged in the database with
   `skip`/`take`; the browser only ever receives one page. Low-volume operational lists (recovery cases,
   settlement cases) are capped at 200 rows, ordered with the most urgent first.
2. **Normalise what the browser sends.** Use `normalisePage()` from `lib/domain/pagination.ts`: page and page size
   become integers, page size is capped (100 by default, 50 for the admin cards lists), the page is capped at
   10,000. Sort columns are allow-listed with `pickSortField()` / `pickSortDirection()`; an unknown column falls back
   to the default instead of being passed to Prisma (the members table previously sorted by any field name it was
   sent). Status filters from the URL are checked against the Prisma enum.
3. **Order by a unique key last.** Every paged `orderBy` ends with `{ id: <same direction> }`. Rows that share the
   sort value — for example all audit events written in one transaction, which share the transaction's `now()` —
   otherwise come back in an arbitrary order on each page, so a row can show on two pages or on none.
   `tests/integration/query-pagination.test.ts` reproduces that (22 distinct events out of 23 without the tie-breaker).
4. **Date filters are Lagos calendar days.** `instantRangeFilter(from, to)` turns a date-only `YYYY-MM-DD` into the
   Africa/Lagos day: `to` includes the whole day (`< next Lagos midnight`). The audit log's "to" date previously
   excluded everything on that day.
5. **Select only what the page shows** and compute dashboard numbers with `count`/`groupBy`, never by loading rows.
   The admin loans page's summary cards use one `groupBy(status)`; the dashboard uses counts.
6. **No per-row awaits in a loop.** The receipt review queue looked up duplicates and earlier rejections for each row
   one after another; they now run concurrently for the page (≤ 50 rows).

## What changed in P5-03

| Area | Before | After |
|---|---|---|
| Admin loans (`/admin/loans`) | every loan loaded, filtered/searched in the browser | status + member search (name, email, membership no.) in the database, 20 per page, URL `?status=&q=&page=` |
| Admin savings plans (`/admin/savings`) | every plan loaded, searched in the browser | status + search (member name/email/username, plan type) in the database, 20 per page |
| Admin members table | any sort field accepted; related columns (status, gender, phone) failed; no tie-breaker | allow-listed sort incl. related columns, id tie-breaker, capped page size |
| Audit log (admin and member) | `createdAt` only; end date excluded its own day | id tie-breaker; Lagos-day date range |
| Recently confirmed receipts, reversals, wallet withdrawals, campaigns, policy drafts, member loan history | non-unique order | id tie-breaker |
| Review queue | per-row lookups awaited sequentially | concurrent per page |
| Unused unbounded queries | `getMembersLastMonth`, `getPendingApprovals`, `getPendingEAjoApplications`, admin `getAllMembers`, `getJournalEntries` loaded whole tables | removed (nothing called them) |

## Indexes added (migration `p5_03_query_indexes`)

Measured on the synthetic volume below (PostgreSQL 16, 4 vCPU container, warm cache), `EXPLAIN ANALYZE` execution
time of the query as the app sends it:

| Query | Before | After | Index |
|---|---|---|---|
| Receipt review queue, page 1 | 9.9 ms (parallel seq scan + sort) | 0.3 ms | `payment_submissions (status, submittedAt)` |
| Recently confirmed receipts, page 1 | 42.2 ms (seq scan, 6.5 MB sort on disk) | 0.6 ms | `payment_submissions (confirmedAt)` |
| Dashboard: latest receipt decisions | 14.8 ms (seq scan) | 0.02 ms | `payment_submissions (confirmedAt)` |
| Reversals page: payments newest first | 14.4 ms (seq scan) | 0.07 ms | `payments (confirmedAt)` |
| Admin loans page | 3.9 ms (seq scan, 10k loans) | 0.05 ms | `loans (createdAt)` |
| Admin savings plans page | 3.6 ms (seq scan, 10k plans) | 0.09 ms | `savings (createdAt)` |
| Admin members table | 1.7 ms (seq scan, 5k users) | 0.03 ms | `users (role, createdAt)` |

Two query shapes were adjusted so the indexes apply: the dashboard's "latest decisions" and "recently confirmed" now
filter `confirmedAt IS NOT NULL` (always true for decided receipts — rejection also sets it) and order
`confirmedAt DESC, id DESC`; "recently confirmed" only adds the "every target is a product I review" anti-join when
the reviewer cannot review every product (a reviewer limited to some products still pays ~12 ms for it at this
volume).

Already fast with existing indexes (no change): audit log page 1 (0.3 ms), audit filtered by action + 90 days
(0.1 ms, count 1.8 ms), audit for one entity (0.1 ms), member activity (0.3 ms), in-app notifications (0.1 ms),
unread badge (0.03 ms), member recent receipts (0.06 ms), due loan instalments / savings periods for jobs (3–4 ms for
4–8k due rows via `(status, dueDate)`), duplicate check by file hash (0.02 ms).

Known limit: offset paging cost grows with depth — audit log page 200 takes 8 ms. Pages are capped at 10,000; use
the filters (action, entity, member, dates) for older history. Switch to keyset (cursor) paging if the audit log
grows past a few million rows.

Index build time on this volume: < 50 ms each (100k receipts). The migration uses plain `CREATE INDEX IF NOT EXISTS`
(Prisma runs migrations in a transaction, so `CONCURRENTLY` is not available); at launch volumes the brief write lock
is not noticeable.

## Polling load (near-live refresh, P4-06)

`scripts/perf/dashboard-poll.pgbench.sql` is one admin-dashboard refresh (`getAdminDashboardStats`: 7 counts and two
"latest 5" lists) plus one unread-badge count. With 10 concurrent clients for 20 s:

| | Refreshes per second | Average latency |
|---|---|---|
| Without the P5-03 indexes | 151 | 66 ms |
| With the P5-03 indexes | 1,075 | 9.3 ms |

Ten staff tabs polling every 15–20 s produce about 0.6 refreshes per second — well under 0.1% of that capacity.
Polling stops on hidden tabs and after 60 minutes idle (see `live-refresh.md`).

## Synthetic data volume

`scripts/perf/synthetic-volume.sql` (scaled by `-v members=N`, default 5,000) creates, per 5,000 members:
10,000 loans (36k instalments), 10,000 savings plans (103k periods), 100,000 receipts (2% waiting) with targets,
91,000 payments, 300,000 notifications and 500,000 audit events (in groups of 5 sharing one `createdAt`). The rows are
**not** financially consistent (no journal or allocations) — they only give the planner realistic sizes. Never run it
against a database the app or the invariant check uses.

## Repeating the measurement

```bash
createdb crystal_kairos_perf_test          # or: su postgres -c "psql -c 'CREATE DATABASE crystal_kairos_perf_test;'"
```

```bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/crystal_kairos_perf_test?schema=public" pnpm prisma migrate deploy
```

```bash
psql "postgresql://postgres:postgres@localhost:5432/crystal_kairos_perf_test" -v members=5000 -f scripts/perf/synthetic-volume.sql
```

```bash
psql "postgresql://postgres:postgres@localhost:5432/crystal_kairos_perf_test" -f scripts/perf/query-plans.sql > plans.txt
```

```bash
pgbench -n -c 10 -j 2 -T 20 -f scripts/perf/dashboard-poll.pgbench.sql "postgresql://postgres:postgres@localhost:5432/crystal_kairos_perf_test"
```

`grep -E "^###|Execution Time" plans.txt` gives the summary. When a query in `query-plans.sql` changes in the app,
update its SQL there too (it mirrors what Prisma sends: same filter, order and limit). Before adding an index, compare
the plan with and without it here; don't add indexes the plans don't use.

## For P5-05

Add to the release checklist: after a migration that touches a listed table, re-run `query-plans.sql` on a
production-sized copy (restore drill database) and compare with the table above.
