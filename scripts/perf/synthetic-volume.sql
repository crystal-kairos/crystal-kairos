-- P5-03 synthetic data volume for query-plan checks. NOT financially consistent (no journal, no
-- allocations): it only gives the planner realistic row counts and value spreads.
-- Run ONLY against a disposable local database (see docs/operations/performance.md):
--   psql "$PERF_DATABASE_URL" -v members=5000 -f scripts/perf/synthetic-volume.sql
-- Row counts scale from :members (default below). Re-running adds another batch with new ids.
\set ON_ERROR_STOP on
\if :{?members}
\else
  \set members 5000
\endif

BEGIN;
SELECT setseed(0.53) AS _seed \gset

-- One staff user who "confirms" the synthetic payments.
INSERT INTO users (id, email, username, name, role, "updatedAt")
VALUES ('00000000-0000-4000-8000-00000000fe11', 'perf-staff@example.test', 'perf-staff', 'Perf Staff', 'ADMIN', now())
ON CONFLICT DO NOTHING;

-- Members (USER) with memberships, created over ~3 years.
CREATE TEMP TABLE perf_members AS
SELECT gen_random_uuid()::text AS id, g AS n,
       now() - (random() * interval '1095 days') AS created
FROM generate_series(1, :members) g;

INSERT INTO users (id, email, username, name, role, "createdAt", "updatedAt")
SELECT id, 'perf-' || id || '@example.test', 'perf-' || id, 'Perf Member ' || n, 'USER', created, created
FROM perf_members;

INSERT INTO memberships (id, status, "userId", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text,
       (CASE WHEN random() < 0.9 THEN 'APPROVED' WHEN random() < 0.5 THEN 'PENDING' ELSE 'REJECTED' END)::"MembershipStatus",
       id, created, created
FROM perf_members;

-- Loans: ~2 per member, 6 instalments each.
CREATE TEMP TABLE perf_loans AS
SELECT gen_random_uuid()::text AS id, m.id AS user_id,
       m.created + (random() * interval '300 days') AS created,
       (ARRAY['PENDING','APPROVED','ACCEPTED','ACTIVE','ACTIVE','ACTIVE','OVERDUE','COMPLETED','COMPLETED','REJECTED'])[1 + floor(random() * 10)::int] AS status
FROM perf_members m, generate_series(1, 2);

INSERT INTO loans (id, "userId", "requestedAmount", "interestRate", duration, purpose, status, "requestedAt", "createdAt", "updatedAt")
SELECT id, user_id, 100000 + floor(random() * 900000), 5, 6, 'Synthetic', status::"LoanStatus", created, created, created
FROM perf_loans;

INSERT INTO loan_instalments (id, "loanId", "instalmentNumber", "dueDate", "principalDue", "interestDue", status, "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, l.id, k, (l.created + k * interval '1 month')::date, 50000, 5000,
       (CASE WHEN (l.created + k * interval '1 month') < now() THEN
          (CASE WHEN random() < 0.85 THEN 'COMPLETED' ELSE 'OVERDUE' END) ELSE 'PENDING' END)::"PaymentPeriodStatus",
       l.created, l.created
FROM perf_loans l, generate_series(1, 6) k
WHERE l.status IN ('ACTIVE', 'OVERDUE', 'COMPLETED');

-- Savings: ~2 plans per member, 12 monthly periods each.
CREATE TEMP TABLE perf_savings AS
SELECT gen_random_uuid()::text AS id, m.id AS user_id, m.created + (random() * interval '200 days') AS created,
       (ARRAY['ACTIVE','ACTIVE','ACTIVE','MATURED','WITHDRAWN','PENDING','CANCELLED'])[1 + floor(random() * 7)::int] AS status
FROM perf_members m, generate_series(1, 2);

INSERT INTO savings (id, "userId", "savingsType", frequency, status, "durationMonths", "ratePercentSnapshot", "rateVersionSnapshot", "targetAmount", "createdAt", "updatedAt")
SELECT id, user_id, 'REGULAR', 'MONTHLY', status::"SavingsStatus", 12, 8, 1, 10000, created, created FROM perf_savings;

INSERT INTO savings_periods (id, "savingsId", "periodNumber", "dueDate", "amountDue", status, "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, s.id, k, (s.created + k * interval '1 month')::date, 10000,
       (CASE WHEN (s.created + k * interval '1 month') < now() THEN
          (CASE WHEN random() < 0.9 THEN 'COMPLETED' ELSE 'OVERDUE' END) ELSE 'PENDING' END)::"PaymentPeriodStatus",
       s.created, s.created
FROM perf_savings s, generate_series(1, 12) k
WHERE s.status <> 'PENDING';

-- Receipts: ~20 per member, 2% still waiting for review.
CREATE TEMP TABLE perf_subs AS
SELECT gen_random_uuid()::text AS id, m.id AS member_id, m.created + (random() * (now() - m.created)) AS submitted,
       (CASE WHEN random() < 0.02 THEN 'SUBMITTED' WHEN random() < 0.93 THEN 'CONFIRMED' ELSE 'REJECTED' END) AS status
FROM perf_members m, generate_series(1, 20);

INSERT INTO payment_submissions (id, "submissionNumber", "memberId", "claimedAmount", "paidOn", status, "submittedAt", "confirmedAt", "bankReference", "fileHash")
SELECT id, 'PERF-SUB-' || id, member_id, 10000, submitted::date, status::"PaymentSubmissionStatus", submitted,
       CASE WHEN status <> 'SUBMITTED' THEN submitted + interval '5 hours' END,
       'REF' || floor(random() * 1e9)::text, md5(id)
FROM perf_subs;

INSERT INTO submission_targets (id, "submissionId", "targetType", "targetId", "requestedAmount")
SELECT gen_random_uuid()::text, s.id, 'SAVINGS', sv.id, 10000
FROM perf_subs s JOIN LATERAL (SELECT id FROM perf_savings WHERE user_id = s.member_id LIMIT 1) sv ON true;

INSERT INTO payments (id, "paymentNumber", "memberId", "totalConfirmedAmount", "valueDate", "confirmedAt", "confirmedById", "idempotencyKey", "submissionId")
SELECT gen_random_uuid()::text, 'PERF-PAY-' || s.id, s.member_id, 10000, s.submitted::date, s.submitted + interval '5 hours',
       '00000000-0000-4000-8000-00000000fe11', 'perf:' || s.id, s.id
FROM perf_subs s WHERE s.status = 'CONFIRMED';

-- Notifications: ~60 per member (in-app + email).
INSERT INTO notifications (id, type, channel, status, "recipientId", body, "createdAt", "updatedAt", "readAt")
SELECT gen_random_uuid()::text, 'PAYMENT_CONFIRMED', ch::"NotificationChannel", 'SENT', m.id, 'Synthetic notification',
       t, t, CASE WHEN ch = 'IN_APP' AND random() < 0.8 THEN t + interval '1 day' END
FROM perf_members m, generate_series(1, 30), unnest(ARRAY['IN_APP', 'EMAIL']) ch,
     LATERAL (SELECT m.created + (random() * (now() - m.created)) AS t) x;

-- Audit events: ~100 per member. Batches of 5 share one createdAt, as events written in one
-- transaction do, so the pagination tie-breaker is exercised.
INSERT INTO audit_events (id, action, "entityType", "entityId", "actorId", "affectedUserId", "actorRole", "createdAt", "timestamp")
SELECT gen_random_uuid()::text,
       (ARRAY['PAYMENT.CONFIRMED','SAVINGS.SUBSCRIBED','LOAN.APPLIED','AUTH.LOGIN','PROFILE.UPDATED'])[1 + (g % 5)],
       (ARRAY['Payment','Savings','Loan','User','User'])[1 + (g % 5)], m.id,
       CASE WHEN g % 3 = 0 THEN m.id END, m.id, 'USER',
       m.created + ((g / 5) * interval '7 days'), m.created + ((g / 5) * interval '7 days')
FROM perf_members m, generate_series(0, 99) g;

COMMIT;
ANALYZE;
