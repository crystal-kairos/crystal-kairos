-- P3-08: wallet withdrawal flow (REQUESTED -> APPROVED -> PAID, or REJECTED / CANCELLED / FAILED).
-- Re-runnable: every statement skips objects that already exist.

ALTER TABLE "wallet_withdrawals"
  ADD COLUMN IF NOT EXISTS "bankName" TEXT,
  ADD COLUMN IF NOT EXISTS "bankCode" TEXT,
  ADD COLUMN IF NOT EXISTS "accountNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "accountName" TEXT,
  ADD COLUMN IF NOT EXISTS "rejectedById" TEXT,
  ADD COLUMN IF NOT EXISTS "rejectedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "failedById" TEXT,
  ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "failureReason" TEXT,
  ADD COLUMN IF NOT EXISTS "paidById" TEXT,
  ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "valueDate" DATE,
  ADD COLUMN IF NOT EXISTS "bankReference" TEXT,
  ADD COLUMN IF NOT EXISTS "evidenceFileId" TEXT,
  ADD COLUMN IF NOT EXISTS "journalEntryId" TEXT,
  ADD COLUMN IF NOT EXISTS "disbursementId" TEXT,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill the payout-account snapshot of any existing request from its bank account.
UPDATE "wallet_withdrawals" w
SET "bankName" = b."bankName",
    "bankCode" = b."bankCode",
    "accountNumber" = b."accountNumber",
    "accountName" = b."accountName"
FROM "bank_accounts" b
WHERE b."id" = w."bankAccountId"
  AND (w."bankName" IS NULL OR w."accountNumber" IS NULL OR w."accountName" IS NULL);

ALTER TABLE "wallet_withdrawals"
  ALTER COLUMN "bankName" SET NOT NULL,
  ALTER COLUMN "accountNumber" SET NOT NULL,
  ALTER COLUMN "accountName" SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "wallet_withdrawals_disbursementId_key" ON "wallet_withdrawals"("disbursementId");
CREATE INDEX IF NOT EXISTS "wallet_withdrawals_status_requestedAt_idx" ON "wallet_withdrawals"("status", "requestedAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_withdrawals_rejectedById_fkey') THEN
    ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_withdrawals_failedById_fkey') THEN
    ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_failedById_fkey" FOREIGN KEY ("failedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_withdrawals_paidById_fkey') THEN
    ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_withdrawals_disbursementId_fkey') THEN
    ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_disbursementId_fkey" FOREIGN KEY ("disbursementId") REFERENCES "disbursements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  -- A paid withdrawal always carries its value date, bank reference, evidence and journal entry.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_wallet_withdrawals_paid_evidence') THEN
    ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "chk_wallet_withdrawals_paid_evidence"
      CHECK ("status" <> 'PAID' OR ("valueDate" IS NOT NULL AND "bankReference" IS NOT NULL
        AND "evidenceFileId" IS NOT NULL AND "journalEntryId" IS NOT NULL));
  END IF;
END $$;
