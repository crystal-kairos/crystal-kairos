-- P5-03: indexes for the highest-volume list queries. Each one was checked with EXPLAIN ANALYZE on
-- synthetic volume (docs/operations/performance.md); all are plain b-tree indexes on small tables
-- at launch (build time measured at < 50 ms per index on 100k rows). Re-runnable.

-- Receipt review queue: status = SUBMITTED, oldest first (was a parallel seq scan + sort).
CREATE INDEX IF NOT EXISTS "payment_submissions_status_submittedAt_idx" ON "payment_submissions"("status", "submittedAt");

-- "Recently confirmed" receipts and the admin dashboard's latest decisions, newest first
-- (was a seq scan with an on-disk sort).
CREATE INDEX IF NOT EXISTS "payment_submissions_confirmedAt_idx" ON "payment_submissions"("confirmedAt");

-- Reversals page: payments newest first (was a seq scan + top-N sort).
CREATE INDEX IF NOT EXISTS "payments_confirmedAt_idx" ON "payments"("confirmedAt");

-- Admin loans / savings plans / members lists, newest (or oldest) first.
CREATE INDEX IF NOT EXISTS "loans_createdAt_idx" ON "loans"("createdAt");
CREATE INDEX IF NOT EXISTS "savings_createdAt_idx" ON "savings"("createdAt");
CREATE INDEX IF NOT EXISTS "users_role_createdAt_idx" ON "users"("role", "createdAt");
