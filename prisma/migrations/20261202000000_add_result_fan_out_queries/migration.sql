-- Search queries each platform ran to build its answer (DataForSEO
-- fan_out_queries). Existing rows get an empty list.
ALTER TABLE "Result" ADD COLUMN IF NOT EXISTS "fanOutQueries" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
