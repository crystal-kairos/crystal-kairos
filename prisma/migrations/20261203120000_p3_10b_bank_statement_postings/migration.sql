-- P3-10B (OQ-30): bank charges and interest drafted by staff, posted after OWNER approval.
-- Re-runnable: every statement skips objects that already exist.

ALTER TYPE "LedgerAccountType" ADD VALUE IF NOT EXISTS 'BANK_CHARGES_EXPENSE';
ALTER TYPE "LedgerAccountType" ADD VALUE IF NOT EXISTS 'BANK_INTEREST_INCOME';

DO $$ BEGIN
  CREATE TYPE "BankStatementPostingKind" AS ENUM ('BANK_CHARGE', 'BANK_INTEREST');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "BankStatementPostingStatus" AS ENUM ('PENDING_APPROVAL', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "bank_statement_postings" (
    "id" TEXT NOT NULL,
    "postingNumber" TEXT NOT NULL,
    "kind" "BankStatementPostingKind" NOT NULL,
    "amount" DECIMAL(15,2) NOT NULL,
    "valueDate" DATE NOT NULL,
    "statementNarration" TEXT NOT NULL,
    "bankReference" TEXT,
    "evidenceFileId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "BankStatementPostingStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "requestedById" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "journalEntryId" TEXT,
    "reversedById" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversalJournalEntryId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statement_postings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "bank_statement_postings_postingNumber_key" ON "bank_statement_postings"("postingNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "bank_statement_postings_journalEntryId_key" ON "bank_statement_postings"("journalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "bank_statement_postings_reversalJournalEntryId_key" ON "bank_statement_postings"("reversalJournalEntryId");
CREATE UNIQUE INDEX IF NOT EXISTS "bank_statement_postings_idempotencyKey_key" ON "bank_statement_postings"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "bank_statement_postings_status_requestedAt_idx" ON "bank_statement_postings"("status", "requestedAt");
CREATE INDEX IF NOT EXISTS "bank_statement_postings_valueDate_idx" ON "bank_statement_postings"("valueDate");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_postings_requestedById_fkey') THEN
    ALTER TABLE "bank_statement_postings" ADD CONSTRAINT "bank_statement_postings_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_postings_decidedById_fkey') THEN
    ALTER TABLE "bank_statement_postings" ADD CONSTRAINT "bank_statement_postings_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_postings_reversedById_fkey') THEN
    ALTER TABLE "bank_statement_postings" ADD CONSTRAINT "bank_statement_postings_reversedById_fkey" FOREIGN KEY ("reversedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_postings_amount_positive') THEN
    ALTER TABLE "bank_statement_postings" ADD CONSTRAINT "bank_statement_postings_amount_positive" CHECK ("amount" > 0);
  END IF;
END $$;
