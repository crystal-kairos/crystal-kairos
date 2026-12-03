-- P3-10: unidentified deposits (suspense) and bank reconciliation.
-- Re-runnable: every statement skips objects that already exist.

DO $$ BEGIN
  CREATE TYPE "UnidentifiedDepositStatus" AS ENUM ('UNMATCHED', 'ASSIGNED', 'MATCHED', 'REFUNDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "BankReconciliationStatus" AS ENUM ('OPEN', 'RECONCILED', 'DISCREPANCY');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "unidentified_deposits" (
    "id" TEXT NOT NULL,
    "depositNumber" TEXT NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "valueDate" DATE NOT NULL,
    "bankReference" TEXT NOT NULL,
    "narration" TEXT,
    "senderName" TEXT,
    "evidenceFileId" TEXT NOT NULL,
    "status" "UnidentifiedDepositStatus" NOT NULL DEFAULT 'UNMATCHED',
    "recordedById" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordReason" TEXT NOT NULL,
    "depositJournalEntryId" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionReason" TEXT,
    "memberId" TEXT,
    "paymentId" TEXT,
    "matchedSubmissionId" TEXT,
    "refundRecipientName" TEXT,
    "refundBankName" TEXT,
    "refundAccountNumber" TEXT,
    "refundBankReference" TEXT,
    "refundValueDate" DATE,
    "refundEvidenceFileId" TEXT,
    "refundJournalEntryId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "unidentified_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "bank_reconciliations" (
    "id" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "asOfDate" DATE NOT NULL,
    "statementBalance" DECIMAL(15,2) NOT NULL,
    "ledgerBalance" DECIMAL(15,2) NOT NULL,
    "difference" DECIMAL(15,2) NOT NULL,
    "status" "BankReconciliationStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,
    "differenceExplanation" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "bank_reconciliation_items" (
    "id" TEXT NOT NULL,
    "reconciliationId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "matchedById" TEXT NOT NULL,
    "matchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliation_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_depositNumber_key" ON "unidentified_deposits"("depositNumber");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_depositJournalEntryId_key" ON "unidentified_deposits"("depositJournalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_paymentId_key" ON "unidentified_deposits"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_matchedSubmissionId_key" ON "unidentified_deposits"("matchedSubmissionId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_refundJournalEntryId_key" ON "unidentified_deposits"("refundJournalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "unidentified_deposits_idempotencyKey_key" ON "unidentified_deposits"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "unidentified_deposits_status_valueDate_idx" ON "unidentified_deposits"("status", "valueDate");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "unidentified_deposits_memberId_idx" ON "unidentified_deposits"("memberId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "unidentified_deposits_bankReference_idx" ON "unidentified_deposits"("bankReference");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "bank_reconciliations_asOfDate_key" ON "bank_reconciliations"("asOfDate");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "bank_reconciliations_status_idx" ON "bank_reconciliations"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "bank_reconciliation_items_journalEntryId_idx" ON "bank_reconciliation_items"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "bank_reconciliation_items_reconciliationId_journalEntryId_key" ON "bank_reconciliation_items"("reconciliationId", "journalEntryId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_recordedById_fkey') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_resolvedById_fkey') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_memberId_fkey') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_paymentId_fkey') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_matchedSubmissionId_fkey') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_matchedSubmissionId_fkey" FOREIGN KEY ("matchedSubmissionId") REFERENCES "payment_submissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_createdById_fkey') THEN
    ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_closedById_fkey') THEN
    ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliation_items_reconciliationId_fkey') THEN
    ALTER TABLE "bank_reconciliation_items" ADD CONSTRAINT "bank_reconciliation_items_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "bank_reconciliations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliation_items_journalEntryId_fkey') THEN
    ALTER TABLE "bank_reconciliation_items" ADD CONSTRAINT "bank_reconciliation_items_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliation_items_matchedById_fkey') THEN
    ALTER TABLE "bank_reconciliation_items" ADD CONSTRAINT "bank_reconciliation_items_matchedById_fkey" FOREIGN KEY ("matchedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Amounts are positive; a refund/assignment never exceeds the deposit (enforced in the service).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'unidentified_deposits_amount_positive') THEN
    ALTER TABLE "unidentified_deposits" ADD CONSTRAINT "unidentified_deposits_amount_positive" CHECK ("amount" > 0);
  END IF;
END $$;
