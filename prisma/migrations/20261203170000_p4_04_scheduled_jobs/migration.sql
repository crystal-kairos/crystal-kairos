-- P4-04: scheduled, catch-up and idempotent background jobs (JobRun, JobLease).
-- Re-runnable: every statement skips objects that already exist.

DO $$ BEGIN
  CREATE TYPE "JobRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "job_runs" (
    "id" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "runKey" TEXT NOT NULL,
    "asOf" TEXT NOT NULL,
    "status" "JobRunStatus" NOT NULL DEFAULT 'RUNNING',
    "cursor" TEXT,
    "invocations" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "recordsProcessed" INTEGER NOT NULL DEFAULT 0,
    "recordsFailed" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "metadata" JSONB,
    "trigger" TEXT NOT NULL DEFAULT 'CRON',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastProgressAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "job_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "job_leases" (
    "jobName" TEXT NOT NULL,
    "lockedBy" TEXT NOT NULL,
    "leaseAcquiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_leases_pkey" PRIMARY KEY ("jobName")
);

CREATE INDEX IF NOT EXISTS "job_runs_jobName_status_finishedAt_idx" ON "job_runs"("jobName", "status", "finishedAt");
CREATE INDEX IF NOT EXISTS "job_runs_startedAt_idx" ON "job_runs"("startedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "job_runs_jobName_runKey_key" ON "job_runs"("jobName", "runKey");
