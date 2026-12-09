-- UF-09: Bank name-match policy staff override columns and policy-change notification event.

ALTER TYPE "NotificationEventType" ADD VALUE IF NOT EXISTS 'BANK_POLICY_CHANGED';

ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "nameCheckOverrideAt" TIMESTAMP(3);
ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "nameCheckOverrideBy" TEXT;
ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "nameCheckOverrideReason" TEXT;
