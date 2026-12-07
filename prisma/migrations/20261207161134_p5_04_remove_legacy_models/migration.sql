-- P5-04: remove the legacy models (guide Revision 2, §3.1) with a forward migration (OQ-09, owner 2026-12-07).
--
-- Nothing is deleted: legacy tables and the dropped columns' values are moved into the
-- `legacy_archive` schema, which Prisma does not manage. The app no longer reads them; they are kept
-- for traceability and can be dropped by the owner after launch (docs/operations/member-import.md).
-- Every statement is re-runnable.

CREATE SCHEMA IF NOT EXISTS "legacy_archive";

-- 1. Legacy Transaction table (replaced by PaymentSubmission / Payment / Disbursement / journal).
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_bankAccountId_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_eAjoId_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_eAjoMemberId_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_loanId_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_processedBy_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_recordedBy_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_savingsId_fkey";
ALTER TABLE IF EXISTS "public"."transactions" DROP CONSTRAINT IF EXISTS "transactions_userId_fkey";

-- 2. Legacy single-user EAjo table (replaced by EAjoGroup / EAjoMember).
ALTER TABLE IF EXISTS "public"."e_ajo" DROP CONSTRAINT IF EXISTS "e_ajo_userId_fkey";

-- Move the tables (with their indexes) into the archive schema.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['transactions', 'e_ajo', 'ajo_fee_configs', 'LoanSettings'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      IF to_regclass(format('legacy_archive.%I', t)) IS NOT NULL THEN
        RAISE EXCEPTION 'legacy_archive.% already exists; resolve by hand before re-running', t;
      END IF;
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA legacy_archive', t);
    END IF;
  END LOOP;
END $$;

-- Move the enums only those archived tables use.
DO $$
DECLARE e text;
BEGIN
  FOREACH e IN ARRAY ARRAY['TransactionCategory', 'TransactionStatus', 'TransactionType'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_type ty JOIN pg_namespace n ON n.oid = ty.typnamespace
      WHERE n.nspname = 'public' AND ty.typname = e
    ) THEN
      EXECUTE format('ALTER TYPE public.%I SET SCHEMA legacy_archive', e);
    END IF;
  END LOOP;
END $$;

-- 3. Legacy free-text guarantor/bank columns on e_ajo_members (P3-05 links the guarantor through
--    GuaranteeReservation and pays out to the member's verified BankAccount).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'e_ajo_members' AND column_name = 'guarantorName'
  ) THEN
    CREATE TABLE IF NOT EXISTS "legacy_archive"."e_ajo_member_legacy_fields" (
      "eajoMemberId" TEXT PRIMARY KEY,
      "guarantorName" TEXT,
      "guarantorPhoneNumber" TEXT,
      "bankName" TEXT,
      "accountNumber" TEXT,
      "accountName" TEXT,
      "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO "legacy_archive"."e_ajo_member_legacy_fields"
      ("eajoMemberId", "guarantorName", "guarantorPhoneNumber", "bankName", "accountNumber", "accountName")
    SELECT "id", "guarantorName", "guarantorPhoneNumber", "bankName", "accountNumber", "accountName"
    FROM "public"."e_ajo_members"
    WHERE COALESCE("guarantorName", "guarantorPhoneNumber", "bankName", "accountNumber", "accountName") IS NOT NULL
    ON CONFLICT ("eajoMemberId") DO NOTHING;
  END IF;
END $$;

ALTER TABLE "public"."e_ajo_members"
  DROP COLUMN IF EXISTS "accountName",
  DROP COLUMN IF EXISTS "accountNumber",
  DROP COLUMN IF EXISTS "bankName",
  DROP COLUMN IF EXISTS "guarantorName",
  DROP COLUMN IF EXISTS "guarantorPhoneNumber";

-- 4. Membership tier (tier pricing was removed in P3-04; no code reads it).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'memberships' AND column_name = 'tier'
  ) THEN
    CREATE TABLE IF NOT EXISTS "legacy_archive"."membership_tiers" (
      "membershipId" TEXT PRIMARY KEY,
      "tier" TEXT NOT NULL,
      "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO "legacy_archive"."membership_tiers" ("membershipId", "tier")
    SELECT "id", "tier"::text FROM "public"."memberships"
    ON CONFLICT ("membershipId") DO NOTHING;
  END IF;
END $$;

ALTER TABLE "public"."memberships" DROP COLUMN IF EXISTS "tier";
DROP TYPE IF EXISTS "public"."MembershipTier";
