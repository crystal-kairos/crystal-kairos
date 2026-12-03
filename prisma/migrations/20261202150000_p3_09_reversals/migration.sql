-- P3-09: payment/disbursement reversals: capacity-breach alerts and OWNER manual-correction tasks.
-- Re-runnable: every statement skips objects that already exist.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CapacityBreachKind" AS ENUM ('LOAN_SUPPORT_UNCOVERED', 'GUARANTOR_UNDERFUNDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "StaffTaskStatus" AS ENUM ('OPEN', 'RESOLVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "ManualCorrectionKind" AS ENUM ('SAVINGS_FIRST_DEPOSIT_REVERSAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "capacity_breach_alerts" (
    "id" TEXT NOT NULL,
    "kind" "CapacityBreachKind" NOT NULL,
    "memberId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "requiredAmount" DECIMAL(15,2) NOT NULL,
    "availableAmount" DECIMAL(15,2) NOT NULL,
    "shortfall" DECIMAL(15,2) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "StaffTaskStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "capacity_breach_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "manual_correction_tasks" (
    "id" TEXT NOT NULL,
    "kind" "ManualCorrectionKind" NOT NULL,
    "paymentId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "savingsId" TEXT,
    "requestedById" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "StaffTaskStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "manual_correction_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "capacity_breach_alerts_idempotencyKey_key" ON "capacity_breach_alerts"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "capacity_breach_alerts_status_createdAt_idx" ON "capacity_breach_alerts"("status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "capacity_breach_alerts_memberId_status_idx" ON "capacity_breach_alerts"("memberId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "manual_correction_tasks_idempotencyKey_key" ON "manual_correction_tasks"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "manual_correction_tasks_status_createdAt_idx" ON "manual_correction_tasks"("status", "createdAt");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'capacity_breach_alerts_memberId_fkey') THEN
    ALTER TABLE "capacity_breach_alerts" ADD CONSTRAINT "capacity_breach_alerts_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'capacity_breach_alerts_resolvedById_fkey') THEN
    ALTER TABLE "capacity_breach_alerts" ADD CONSTRAINT "capacity_breach_alerts_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'manual_correction_tasks_paymentId_fkey') THEN
    ALTER TABLE "manual_correction_tasks" ADD CONSTRAINT "manual_correction_tasks_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'manual_correction_tasks_memberId_fkey') THEN
    ALTER TABLE "manual_correction_tasks" ADD CONSTRAINT "manual_correction_tasks_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'manual_correction_tasks_requestedById_fkey') THEN
    ALTER TABLE "manual_correction_tasks" ADD CONSTRAINT "manual_correction_tasks_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'manual_correction_tasks_resolvedById_fkey') THEN
    ALTER TABLE "manual_correction_tasks" ADD CONSTRAINT "manual_correction_tasks_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;


-- CHECK constraints (amounts never negative)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'capacity_breach_alerts_amounts_check') THEN
    ALTER TABLE "capacity_breach_alerts" ADD CONSTRAINT "capacity_breach_alerts_amounts_check"
      CHECK ("requiredAmount" >= 0 AND "availableAmount" >= 0 AND "shortfall" > 0);
  END IF;
END $$;
