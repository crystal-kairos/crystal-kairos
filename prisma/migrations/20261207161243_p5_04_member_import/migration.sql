-- P5-04: traceability tables for the pre-launch member import (re-runnable).

CREATE TABLE IF NOT EXISTS "import_batches" (
    "id" TEXT NOT NULL,
    "sourceSystem" TEXT NOT NULL,
    "approvalHash" TEXT NOT NULL,
    "membersFileSha256" TEXT NOT NULL,
    "balancesFileSha256" TEXT,
    "approvedById" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "imported_records" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sourceSystem" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceRowId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imported_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "import_batches_sourceSystem_idx" ON "import_batches"("sourceSystem");
CREATE INDEX IF NOT EXISTS "imported_records_entityType_entityId_idx" ON "imported_records"("entityType", "entityId");
CREATE UNIQUE INDEX IF NOT EXISTS "imported_records_sourceSystem_sourceKind_sourceRowId_key" ON "imported_records"("sourceSystem", "sourceKind", "sourceRowId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'import_batches_approvedById_fkey') THEN
    ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'imported_records_batchId_fkey') THEN
    ALTER TABLE "imported_records" ADD CONSTRAINT "imported_records_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "import_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
