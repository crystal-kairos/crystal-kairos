-- P5-03: EXPLAIN ANALYZE for the highest-volume list queries, written to match what Prisma sends
-- for each service (same WHERE, ORDER BY with the id tie-breaker, LIMIT/OFFSET).
-- Usage: psql "$PERF_DATABASE_URL" -f scripts/perf/query-plans.sql > plans.txt
\set ON_ERROR_STOP on
\pset pager off
SELECT id AS member FROM users WHERE role = 'USER' AND email LIKE 'perf-%' ORDER BY "createdAt" LIMIT 1 OFFSET 100 \gset
\set plan 'EXPLAIN (ANALYZE, BUFFERS, SUMMARY ON)'

\echo '### Q1 admin audit log, page 1 (queryAuditEvents)'
:plan SELECT * FROM audit_events ORDER BY "createdAt" DESC, id DESC LIMIT 20 OFFSET 0;
\echo '### Q1b admin audit log, page 200'
:plan SELECT * FROM audit_events ORDER BY "createdAt" DESC, id DESC LIMIT 20 OFFSET 3980;
\echo '### Q2 admin audit log filtered by action + date range'
:plan SELECT * FROM audit_events WHERE action = 'LOAN.APPLIED' AND "createdAt" >= now() - interval '90 days' AND "createdAt" < now() ORDER BY "createdAt" DESC, id DESC LIMIT 20;
\echo '### Q2b count for the same filter'
:plan SELECT count(*) FROM audit_events WHERE action = 'LOAN.APPLIED' AND "createdAt" >= now() - interval '90 days' AND "createdAt" < now();
\echo '### Q3 audit for one entity (entity detail)'
:plan SELECT * FROM audit_events WHERE "entityType" = 'User' AND "entityId" = :'member' ORDER BY "createdAt" DESC, id DESC LIMIT 20;
\echo '### Q4 member activity (queryMemberAuditEvents)'
:plan SELECT id, action, "createdAt" FROM audit_events WHERE ("affectedUserId" = :'member' OR ("actorId" = :'member' AND "affectedUserId" IS NULL)) ORDER BY "createdAt" DESC, id DESC LIMIT 15;
\echo '### Q5 in-app notifications page (listInAppNotifications)'
:plan SELECT id, title, body, "createdAt", "readAt" FROM notifications WHERE "recipientId" = :'member' AND channel = 'IN_APP' ORDER BY "createdAt" DESC, id DESC LIMIT 20;
\echo '### Q5b unread badge (countUnreadInApp, polled every 30 s)'
:plan SELECT count(*) FROM notifications WHERE "recipientId" = :'member' AND channel = 'IN_APP' AND "readAt" IS NULL;
\echo '### Q6 receipt review queue (listPaymentReviewQueue)'
:plan SELECT s.* FROM payment_submissions s WHERE s.status = 'SUBMITTED' AND EXISTS (SELECT 1 FROM submission_targets t WHERE t."submissionId" = s.id AND t."targetType" IN ('SAVINGS','LOAN','EAJO','WALLET','FEE')) ORDER BY s."submittedAt" ASC, s."submissionNumber" ASC, s.id ASC LIMIT 20;
\echo '### Q7 recently confirmed receipts, reviewer of every product (listRecentlyConfirmed)'
:plan SELECT s.* FROM payment_submissions s WHERE s.status = 'CONFIRMED' AND s."confirmedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM payments p WHERE p."submissionId" = s.id) AND EXISTS (SELECT 1 FROM submission_targets t WHERE t."submissionId" = s.id) ORDER BY s."confirmedAt" DESC, s.id DESC LIMIT 20;
\echo '### Q7b recently confirmed, reviewer of some products only (adds the anti-join)'
:plan SELECT s.* FROM payment_submissions s WHERE s.status = 'CONFIRMED' AND s."confirmedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM payments p WHERE p."submissionId" = s.id) AND EXISTS (SELECT 1 FROM submission_targets t WHERE t."submissionId" = s.id) AND NOT EXISTS (SELECT 1 FROM submission_targets t WHERE t."submissionId" = s.id AND t."targetType" NOT IN ('SAVINGS','LOAN')) ORDER BY s."confirmedAt" DESC, s.id DESC LIMIT 20;
\echo '### Q8 admin dashboard: recent receipt decisions (getAdminDashboardStats)'
:plan SELECT id FROM payment_submissions WHERE status IN ('CONFIRMED','REJECTED') AND "confirmedAt" IS NOT NULL ORDER BY "confirmedAt" DESC, id DESC LIMIT 5;
\echo '### Q9 reversals page: payments newest first (getReversalOverview)'
:plan SELECT * FROM payments ORDER BY "confirmedAt" DESC, id DESC LIMIT 20;
\echo '### Q10 member recent receipts (getMemberRecentSubmissions)'
:plan SELECT id FROM payment_submissions WHERE "memberId" = :'member' ORDER BY "submittedAt" DESC, id DESC LIMIT 5;
\echo '### Q11 admin loans page (getAllLoansQuery), all statuses'
:plan SELECT l.id FROM loans l ORDER BY l."createdAt" DESC, l.id DESC LIMIT 20;
\echo '### Q11b admin loans page filtered by status'
:plan SELECT l.id FROM loans l WHERE l.status = 'OVERDUE' ORDER BY l."createdAt" DESC, l.id DESC LIMIT 20;
\echo '### Q12 admin savings plans page (getAllUserSavings)'
:plan SELECT s.id FROM savings s ORDER BY s."createdAt" DESC, s.id DESC LIMIT 20;
\echo '### Q13 admin members list (getAllMembers)'
:plan SELECT u.id FROM users u WHERE u.role = 'USER' ORDER BY u."createdAt" ASC, u.id ASC LIMIT 5 OFFSET 0;
\echo '### Q14 member loan history (getLoanRecords)'
:plan SELECT * FROM loans WHERE "userId" = :'member' ORDER BY "createdAt" ASC, id ASC LIMIT 5;
\echo '### Q15 overdue loan instalments (lateness/withdrawal checks, due reminders)'
:plan SELECT id FROM loan_instalments WHERE status IN ('PENDING','OVERDUE') AND "dueDate" <= current_date;
\echo '### Q16 savings periods due (forfeiture/reminders)'
:plan SELECT id FROM savings_periods WHERE status IN ('PENDING','OVERDUE') AND "dueDate" <= current_date;
\echo '### Q17 duplicate check by file hash (findDuplicateWarnings)'
:plan SELECT id FROM payment_submissions WHERE "fileHash" = md5('x') AND status <> 'CANCELLED' LIMIT 5;
