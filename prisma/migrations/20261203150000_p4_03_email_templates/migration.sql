-- P4-03: email-template editor (controlled blocks, revisions, event assignments).
-- Re-runnable: every statement skips objects that already exist.

ALTER TABLE "notification_templates"
  ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "blocks" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "createdById" TEXT,
  ADD COLUMN IF NOT EXISTS "currentVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "eventType" "NotificationEventType",
  ADD COLUMN IF NOT EXISTS "previewText" TEXT,
  ADD COLUMN IF NOT EXISTS "systemKey" TEXT,
  ADD COLUMN IF NOT EXISTS "updatedById" TEXT;

ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "templateVersionId" TEXT;

CREATE TABLE IF NOT EXISTS "notification_template_versions" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "previewText" TEXT,
    "blocks" JSONB NOT NULL,
    "variables" TEXT[],
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_template_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_template_assignments" (
    "eventType" "NotificationEventType" NOT NULL,
    "templateId" TEXT NOT NULL,
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_template_assignments_pkey" PRIMARY KEY ("eventType")
);

CREATE UNIQUE INDEX IF NOT EXISTS "notification_template_versions_templateId_version_key" ON "notification_template_versions"("templateId", "version");
CREATE INDEX IF NOT EXISTS "notification_template_assignments_templateId_idx" ON "notification_template_assignments"("templateId");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_templates_systemKey_key" ON "notification_templates"("systemKey");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_template_versions_templateId_fkey') THEN
    ALTER TABLE "notification_template_versions" ADD CONSTRAINT "notification_template_versions_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_template_assignments_templateId_fkey') THEN
    ALTER TABLE "notification_template_assignments" ADD CONSTRAINT "notification_template_assignments_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_templateVersionId_fkey') THEN
    ALTER TABLE "notifications" ADD CONSTRAINT "notifications_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "notification_template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
