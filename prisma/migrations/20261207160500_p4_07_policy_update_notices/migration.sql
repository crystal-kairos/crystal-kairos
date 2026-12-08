-- P4-07: Policy-update drafts and member announcements
-- Re-runnable migration extending policy_update_drafts with plain-text copy,
-- template/campaign links, and edit/discard audit fields.

ALTER TABLE "policy_update_drafts"
  ADD COLUMN IF NOT EXISTS "bodyText" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "campaignId" TEXT,
  ADD COLUMN IF NOT EXISTS "createdById" TEXT,
  ADD COLUMN IF NOT EXISTS "discardReason" TEXT,
  ADD COLUMN IF NOT EXISTS "discardedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "discardedById" TEXT,
  ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "editedById" TEXT,
  ADD COLUMN IF NOT EXISTS "templateId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "policy_update_drafts_campaignId_key"
  ON "policy_update_drafts"("campaignId");

CREATE INDEX IF NOT EXISTS "policy_update_drafts_status_updatedAt_idx"
  ON "policy_update_drafts"("status", "updatedAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_createdById_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_editedById_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_editedById_fkey"
      FOREIGN KEY ("editedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_sentById_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_sentById_fkey"
      FOREIGN KEY ("sentById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_discardedById_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_discardedById_fkey"
      FOREIGN KEY ("discardedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_templateId_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_templateId_fkey"
      FOREIGN KEY ("templateId") REFERENCES "notification_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_update_drafts_campaignId_fkey') THEN
    ALTER TABLE "policy_update_drafts"
      ADD CONSTRAINT "policy_update_drafts_campaignId_fkey"
      FOREIGN KEY ("campaignId") REFERENCES "notification_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
