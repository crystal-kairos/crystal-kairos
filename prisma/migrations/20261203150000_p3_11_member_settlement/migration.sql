-- P3-11 (§2.13, D-18, A-16): member settlement cases (death/exit), next-of-kin contact log, payees and
-- claim documents. Disbursement.bankAccountId becomes optional for MEMBER_SETTLEMENT payouts to payees.
-- Re-runnable: every statement skips objects that already exist.

DO $$ BEGIN
  CREATE TYPE "SettlementCaseType" AS ENUM ('DECEASED', 'EXIT', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SettlementCaseStatus" AS ENUM ('OPEN', 'AWAITING_CLAIM', 'COMPUTED', 'APPROVED', 'PAYING', 'CLOSED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SettlementContactMethod" AS ENUM ('PHONE', 'IN_PERSON', 'EMAIL', 'SMS', 'LETTER', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SettlementPayeeStatus" AS ENUM ('PENDING', 'PAID', 'REMOVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SettlementDocumentKind" AS ENUM ('DEATH_CERTIFICATE', 'EXIT_LETTER', 'ID_DOCUMENT', 'LETTER_OF_ADMINISTRATION', 'AFFIDAVIT', 'PAYOUT_EVIDENCE', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "disbursements" ALTER COLUMN "bankAccountId" DROP NOT NULL;

CREATE TABLE IF NOT EXISTS "member_settlement_cases" (
    "id" TEXT NOT NULL,
    "caseNumber" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "type" "SettlementCaseType" NOT NULL,
    "eventDate" DATE NOT NULL,
    "status" "SettlementCaseStatus" NOT NULL DEFAULT 'OPEN',
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "openedById" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "priorIsActive" BOOLEAN NOT NULL,
    "priorDeactivationReason" "UserDeactivationReason",
    "priorDeactivatedAt" TIMESTAMP(3),
    "priorDeactivatedById" TEXT,
    "awaitingClaimAt" TIMESTAMP(3),
    "computedById" TEXT,
    "computedAt" TIMESTAMP(3),
    "summary" JSONB,
    "netAmount" DECIMAL(15,2),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "payableJournalEntryId" TEXT,
    "payingAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "closeNote" TEXT,
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_settlement_cases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "settlement_contact_logs" (
    "id" TEXT NOT NULL,
    "settlementCaseId" TEXT NOT NULL,
    "contactedOn" DATE NOT NULL,
    "method" "SettlementContactMethod" NOT NULL,
    "contactPerson" TEXT NOT NULL,
    "relationship" "Relationship",
    "nextOfKinId" TEXT,
    "summary" TEXT NOT NULL,
    "staffUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_contact_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "settlement_payees" (
    "id" TEXT NOT NULL,
    "settlementCaseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" "Relationship" NOT NULL,
    "nextOfKinId" TEXT,
    "bankName" TEXT NOT NULL,
    "bankCode" TEXT NOT NULL,
    "accountNumber" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" TIMESTAMP(3),
    "percentage" DECIMAL(5,2) NOT NULL,
    "amount" DECIMAL(15,2),
    "status" "SettlementPayeeStatus" NOT NULL DEFAULT 'PENDING',
    "disbursementId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedById" TEXT,
    "removedAt" TIMESTAMP(3),
    "removeReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_payees_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "settlement_documents" (
    "id" TEXT NOT NULL,
    "settlementCaseId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "kind" "SettlementDocumentKind" NOT NULL,
    "description" TEXT,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "member_settlement_cases_caseNumber_key" ON "member_settlement_cases"("caseNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "member_settlement_cases_payableJournalEntryId_key" ON "member_settlement_cases"("payableJournalEntryId");

CREATE UNIQUE INDEX IF NOT EXISTS "member_settlement_cases_idempotencyKey_key" ON "member_settlement_cases"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "member_settlement_cases_memberId_idx" ON "member_settlement_cases"("memberId");

CREATE INDEX IF NOT EXISTS "member_settlement_cases_status_openedAt_idx" ON "member_settlement_cases"("status", "openedAt");

CREATE INDEX IF NOT EXISTS "settlement_contact_logs_settlementCaseId_contactedOn_idx" ON "settlement_contact_logs"("settlementCaseId", "contactedOn");

CREATE UNIQUE INDEX IF NOT EXISTS "settlement_payees_disbursementId_key" ON "settlement_payees"("disbursementId");

CREATE INDEX IF NOT EXISTS "settlement_payees_settlementCaseId_status_idx" ON "settlement_payees"("settlementCaseId", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "settlement_documents_fileId_key" ON "settlement_documents"("fileId");

CREATE INDEX IF NOT EXISTS "settlement_documents_settlementCaseId_idx" ON "settlement_documents"("settlementCaseId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_memberId_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_openedById_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_computedById_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_computedById_fkey" FOREIGN KEY ("computedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_approvedById_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_closedById_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_cancelledById_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_payableJournalEntryId_fkey') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_payableJournalEntryId_fkey" FOREIGN KEY ("payableJournalEntryId") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_contact_logs_settlementCaseId_fkey') THEN
    ALTER TABLE "settlement_contact_logs" ADD CONSTRAINT "settlement_contact_logs_settlementCaseId_fkey" FOREIGN KEY ("settlementCaseId") REFERENCES "member_settlement_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_contact_logs_nextOfKinId_fkey') THEN
    ALTER TABLE "settlement_contact_logs" ADD CONSTRAINT "settlement_contact_logs_nextOfKinId_fkey" FOREIGN KEY ("nextOfKinId") REFERENCES "next_of_kins"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_contact_logs_staffUserId_fkey') THEN
    ALTER TABLE "settlement_contact_logs" ADD CONSTRAINT "settlement_contact_logs_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_settlementCaseId_fkey') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_settlementCaseId_fkey" FOREIGN KEY ("settlementCaseId") REFERENCES "member_settlement_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_nextOfKinId_fkey') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_nextOfKinId_fkey" FOREIGN KEY ("nextOfKinId") REFERENCES "next_of_kins"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_disbursementId_fkey') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_disbursementId_fkey" FOREIGN KEY ("disbursementId") REFERENCES "disbursements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_createdById_fkey') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_removedById_fkey') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_documents_settlementCaseId_fkey') THEN
    ALTER TABLE "settlement_documents" ADD CONSTRAINT "settlement_documents_settlementCaseId_fkey" FOREIGN KEY ("settlementCaseId") REFERENCES "member_settlement_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_documents_fileId_fkey') THEN
    ALTER TABLE "settlement_documents" ADD CONSTRAINT "settlement_documents_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "stored_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_documents_uploadedById_fkey') THEN
    ALTER TABLE "settlement_documents" ADD CONSTRAINT "settlement_documents_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Only settlement payouts (to next-of-kin payees, snapshot on settlement_payees) may have no member bank account.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'disbursements_bank_account_required') THEN
    ALTER TABLE "disbursements" ADD CONSTRAINT "disbursements_bank_account_required" CHECK ("bankAccountId" IS NOT NULL OR "purpose" = 'MEMBER_SETTLEMENT');
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_percentage_range') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_percentage_range" CHECK ("percentage" > 0 AND "percentage" <= 100);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'settlement_payees_amount_non_negative') THEN
    ALTER TABLE "settlement_payees" ADD CONSTRAINT "settlement_payees_amount_non_negative" CHECK ("amount" IS NULL OR "amount" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_settlement_cases_net_non_negative') THEN
    ALTER TABLE "member_settlement_cases" ADD CONSTRAINT "member_settlement_cases_net_non_negative" CHECK ("netAmount" IS NULL OR "netAmount" >= 0);
  END IF;
END $$;

-- One case per member unless the earlier one was cancelled (a CLOSED case keeps the account settled).
CREATE UNIQUE INDEX IF NOT EXISTS "member_settlement_cases_one_per_member" ON "member_settlement_cases"("memberId") WHERE "status" <> 'CANCELLED';
