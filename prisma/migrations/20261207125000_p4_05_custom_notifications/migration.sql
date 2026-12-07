-- P4-05: controlled custom and bulk notification campaigns (NotificationCampaign + Notification.campaignId).
-- Re-runnable: every statement skips objects that already exist.

DO $$ BEGIN
  CREATE TYPE "NotificationAudienceType" AS ENUM (
    'SPECIFIC_MEMBERS',
    'APPROVED_MEMBERS',
    'ACTIVE_EAJO_PARTICIPANTS',
    'MEMBERS_WITH_DUE_OBLIGATIONS',
    'ALL_ACTIVE_MEMBERS'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "NotificationCampaignCategory" AS ENUM ('ANNOUNCEMENT', 'ESSENTIAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "NotificationCampaignStatus" AS ENUM ('SCHEDULED', 'DISPATCHING', 'SENT', 'CANCELLED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "notification_campaigns" (
    "id" TEXT NOT NULL,
    "eventType" "NotificationEventType" NOT NULL DEFAULT 'ADMIN_BROADCAST',
    "category" "NotificationCampaignCategory" NOT NULL DEFAULT 'ANNOUNCEMENT',
    "status" "NotificationCampaignStatus" NOT NULL DEFAULT 'SCHEDULED',
    "audienceType" "NotificationAudienceType" NOT NULL,
    "audienceParams" JSONB NOT NULL DEFAULT '{}',
    "channels" "NotificationChannel"[],
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "memberLinkPath" TEXT,
    "templateId" TEXT,
    "eventDedupeKey" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "dispatchedAt" TIMESTAMP(3),
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "enqueuedInAppCount" INTEGER NOT NULL DEFAULT 0,
    "enqueuedEmailCount" INTEGER NOT NULL DEFAULT 0,
    "errorMsg" TEXT,
    "createdById" TEXT NOT NULL,
    "confirmedLargeSend" BOOLEAN NOT NULL DEFAULT false,
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_campaigns_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "campaignId" TEXT;

CREATE INDEX IF NOT EXISTS "notification_campaigns_status_scheduledFor_idx" ON "notification_campaigns"("status", "scheduledFor");
CREATE INDEX IF NOT EXISTS "notification_campaigns_createdAt_idx" ON "notification_campaigns"("createdAt");
CREATE INDEX IF NOT EXISTS "notification_campaigns_createdById_idx" ON "notification_campaigns"("createdById");
CREATE INDEX IF NOT EXISTS "notifications_campaignId_channel_status_idx" ON "notifications"("campaignId", "channel", "status");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_createdById_fkey') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_cancelledById_fkey') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_cancelledById_fkey"
      FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_templateId_fkey') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_templateId_fkey"
      FOREIGN KEY ("templateId") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_campaignId_fkey') THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_campaignId_fkey"
      FOREIGN KEY ("campaignId") REFERENCES "notification_campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Database-level integrity constraints
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_counts_nonneg') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_counts_nonneg"
      CHECK ("recipientCount" >= 0 AND "enqueuedInAppCount" >= 0 AND "enqueuedEmailCount" >= 0);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_channels_nonempty') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_channels_nonempty"
      CHECK (coalesce(array_length("channels", 1), 0) >= 1);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_campaigns_scheduled_has_time') THEN
    ALTER TABLE "notification_campaigns"
      ADD CONSTRAINT "notification_campaigns_scheduled_has_time"
      CHECK ("status" <> 'SCHEDULED' OR "scheduledFor" IS NOT NULL);
  END IF;
END $$;
