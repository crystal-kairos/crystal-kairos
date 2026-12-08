-- UF-07: optional legacy membership number from pre-app society records (trimmed, unique where set).

ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "legacyMembershipNumber" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "memberships_legacyMembershipNumber_unique"
  ON "memberships" (LOWER("legacyMembershipNumber"))
  WHERE "legacyMembershipNumber" IS NOT NULL;
