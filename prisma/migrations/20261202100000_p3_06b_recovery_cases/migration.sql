-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "RecoveryCaseStatus" AS ENUM ('ELIGIBLE', 'NOTICE_ISSUED', 'READY_FOR_EXECUTION', 'ON_HOLD', 'EXECUTED', 'CLOSED_PAID', 'CLOSED_WAIVED', 'CLOSED_WRITTEN_OFF');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "RecoveryObligationType" AS ENUM ('LOAN_INSTALMENT', 'EAJO_PERIOD');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "RecoveryActionType" AS ENUM ('OPENED', 'REOPENED', 'NOTICE_ISSUED', 'MARKED_READY', 'HELD', 'HOLD_RELEASED', 'PENALTIES_WAIVED', 'EXECUTED', 'CLOSED_PAID', 'CLOSED_WAIVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "RecoveryFundingSource" AS ENUM ('WALLET', 'OWN_SAVINGS', 'GUARANTOR_SAVINGS');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "recovery_cases" (
    "id" TEXT NOT NULL,
    "obligationType" "RecoveryObligationType" NOT NULL,
    "obligationId" TEXT NOT NULL,
    "loanId" TEXT,
    "eajoMemberId" TEXT,
    "borrowerId" TEXT NOT NULL,
    "guarantorId" TEXT,
    "guaranteeReservationId" TEXT,
    "dueDate" DATE NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "RecoveryCaseStatus" NOT NULL DEFAULT 'ELIGIBLE',
    "statusBeforeHold" "RecoveryCaseStatus",
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "noticeIssuedAt" TIMESTAMP(3),
    "noticeIssuedById" TEXT,
    "noticeDeadline" DATE,
    "holdReason" TEXT,
    "holdUntil" DATE,
    "amountDueSnapshot" DECIMAL(15,2),
    "penaltyDueSnapshot" DECIMAL(15,2),
    "interestDueSnapshot" DECIMAL(15,2),
    "principalDueSnapshot" DECIMAL(15,2),
    "executionAttempts" INTEGER NOT NULL DEFAULT 0,
    "totalRecovered" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recovery_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "recovery_actions" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "type" "RecoveryActionType" NOT NULL,
    "actorId" TEXT,
    "fromStatus" "RecoveryCaseStatus",
    "toStatus" "RecoveryCaseStatus",
    "attemptNumber" INTEGER,
    "idempotencyKey" TEXT,
    "reason" TEXT,
    "amount" DECIMAL(15,2),
    "details" JSONB,
    "isSingleOperator" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "recovery_fundings" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "source" "RecoveryFundingSource" NOT NULL,
    "payerId" TEXT NOT NULL,
    "savingsId" TEXT,
    "savingsLotId" TEXT,
    "guaranteeReservationId" TEXT,
    "amount" DECIMAL(15,2) NOT NULL,
    "interestForfeited" BOOLEAN NOT NULL DEFAULT false,
    "paymentId" TEXT,
    "journalEntryId" TEXT,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_fundings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "recovery_cases_idempotencyKey_key" ON "recovery_cases"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_cases_status_openedAt_idx" ON "recovery_cases"("status", "openedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_cases_borrowerId_status_idx" ON "recovery_cases"("borrowerId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_cases_guarantorId_status_idx" ON "recovery_cases"("guarantorId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_cases_loanId_idx" ON "recovery_cases"("loanId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_cases_eajoMemberId_idx" ON "recovery_cases"("eajoMemberId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "recovery_cases_obligationType_obligationId_key" ON "recovery_cases"("obligationType", "obligationId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "recovery_actions_idempotencyKey_key" ON "recovery_actions"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_actions_caseId_createdAt_idx" ON "recovery_actions"("caseId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_fundings_caseId_idx" ON "recovery_fundings"("caseId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_fundings_savingsLotId_idx" ON "recovery_fundings"("savingsLotId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_fundings_guaranteeReservationId_idx" ON "recovery_fundings"("guaranteeReservationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "recovery_fundings_payerId_source_idx" ON "recovery_fundings"("payerId", "source");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_borrowerId_fkey') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_borrowerId_fkey" FOREIGN KEY ("borrowerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_guarantorId_fkey') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_guarantorId_fkey" FOREIGN KEY ("guarantorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_actions_caseId_fkey') THEN
    ALTER TABLE "recovery_actions" ADD CONSTRAINT "recovery_actions_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "recovery_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_actions_actorId_fkey') THEN
    ALTER TABLE "recovery_actions" ADD CONSTRAINT "recovery_actions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_fundings_caseId_fkey') THEN
    ALTER TABLE "recovery_fundings" ADD CONSTRAINT "recovery_fundings_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "recovery_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_fundings_actionId_fkey') THEN
    ALTER TABLE "recovery_fundings" ADD CONSTRAINT "recovery_fundings_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "recovery_actions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_fundings_payerId_fkey') THEN
    ALTER TABLE "recovery_fundings" ADD CONSTRAINT "recovery_fundings_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;


-- CHECK constraints (P3-06B)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_fundings_amount_positive') THEN
    ALTER TABLE "recovery_fundings" ADD CONSTRAINT "recovery_fundings_amount_positive" CHECK ("amount" > 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_total_recovered_non_negative') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_total_recovered_non_negative" CHECK ("totalRecovered" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_attempts_non_negative') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_attempts_non_negative" CHECK ("executionAttempts" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_amount_due_non_negative') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_amount_due_non_negative" CHECK ("amountDueSnapshot" IS NULL OR "amountDueSnapshot" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_cases_obligation_ref') THEN
    ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_obligation_ref" CHECK (("obligationType" = 'LOAN_INSTALMENT' AND "loanId" IS NOT NULL) OR ("obligationType" = 'EAJO_PERIOD' AND "eajoMemberId" IS NOT NULL));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_actions_amount_non_negative') THEN
    ALTER TABLE "recovery_actions" ADD CONSTRAINT "recovery_actions_amount_non_negative" CHECK ("amount" IS NULL OR "amount" >= 0);
  END IF;
END $$;

