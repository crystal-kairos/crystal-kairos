-- P3-06B follow-up: write-off of a recovery case (owner decision OQ-19, option a).
-- A written-off amount is settled without payment: it stops being outstanding everywhere,
-- and the journal records it as bad debt. Written-off penalties are added to "penaltyWaived".

-- AlterEnum
ALTER TYPE "RecoveryActionType" ADD VALUE IF NOT EXISTS 'WRITTEN_OFF';

-- AlterTable
ALTER TABLE "loan_instalments" ADD COLUMN IF NOT EXISTS "principalWrittenOff" DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE "loan_instalments" ADD COLUMN IF NOT EXISTS "interestWrittenOff" DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE "loan_instalments" ADD COLUMN IF NOT EXISTS "writtenOffOn" DATE;

ALTER TABLE "e_ajo_contribution_periods" ADD COLUMN IF NOT EXISTS "contributionWrittenOff" DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE "e_ajo_contribution_periods" ADD COLUMN IF NOT EXISTS "writtenOffOn" DATE;

-- CHECK constraints
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_instalments_written_off_non_negative') THEN
    ALTER TABLE "loan_instalments" ADD CONSTRAINT "loan_instalments_written_off_non_negative"
      CHECK ("principalWrittenOff" >= 0 AND "interestWrittenOff" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_instalments_written_off_within_due') THEN
    ALTER TABLE "loan_instalments" ADD CONSTRAINT "loan_instalments_written_off_within_due"
      CHECK ("principalWrittenOff" <= "principalDue" AND "interestWrittenOff" <= "interestDue");
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'e_ajo_periods_written_off_valid') THEN
    ALTER TABLE "e_ajo_contribution_periods" ADD CONSTRAINT "e_ajo_periods_written_off_valid"
      CHECK ("contributionWrittenOff" >= 0 AND "contributionPaid" + "contributionWrittenOff" <= "contributionDue");
  END IF;
END $$;
