-- P5-03: one admin-dashboard refresh (getAdminDashboardStats) plus the unread badge, as sent while
-- near-live polling (P4-06) is on. Run with pgbench to simulate several open sessions:
--   pgbench -n -c 10 -j 2 -T 30 -f scripts/perf/dashboard-poll.pgbench.sql "$PERF_DATABASE_URL"
\set m random(1, 4000)
SELECT count(*) FROM payment_submissions WHERE status = 'SUBMITTED';
SELECT count(*) FROM loans WHERE status = 'ACCEPTED';
SELECT count(*) FROM disbursements WHERE status IN ('REQUESTED', 'APPROVED');
SELECT count(*) FROM users u JOIN memberships ms ON ms."userId" = u.id WHERE u.role = 'USER' AND ms.status = 'APPROVED';
SELECT count(*) FROM e_ajo_groups WHERE status = 'ACTIVE';
SELECT count(*) FROM memberships WHERE status = 'PENDING';
SELECT count(*) FROM profile_change_requests WHERE status = 'PENDING';
SELECT id FROM payment_submissions WHERE status IN ('CONFIRMED', 'REJECTED') AND "confirmedAt" IS NOT NULL ORDER BY "confirmedAt" DESC, id DESC LIMIT 5;
SELECT id FROM disbursements WHERE status = 'PAID' ORDER BY "disbursedAt" DESC NULLS LAST, "createdAt" DESC LIMIT 5;
SELECT count(*) FROM notifications WHERE "recipientId" = (SELECT id FROM users WHERE role = 'USER' ORDER BY "createdAt", id OFFSET :m LIMIT 1) AND channel = 'IN_APP' AND "readAt" IS NULL;
