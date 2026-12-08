-- UF-02: fixed-window counters for the public registration account lookup (rate limits per IP and per email).
CREATE TABLE IF NOT EXISTS "rate_limit_counters" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_limit_counters_pkey" PRIMARY KEY ("key")
);

CREATE INDEX IF NOT EXISTS "rate_limit_counters_updatedAt_idx" ON "rate_limit_counters"("updatedAt");
