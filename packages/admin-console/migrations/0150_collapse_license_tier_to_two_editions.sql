ALTER TABLE "tenant" ALTER COLUMN "license_tier" DROP DEFAULT;

UPDATE "tenant" SET "license_tier" = 'community' WHERE "license_tier" = 'free';

ALTER TYPE "license_tier" RENAME TO "license_tier_legacy";

CREATE TYPE "license_tier" AS ENUM ('community', 'enterprise');

ALTER TABLE "tenant"
  ALTER COLUMN "license_tier" TYPE "license_tier"
  USING "license_tier"::text::"license_tier";

ALTER TABLE "tenant" ALTER COLUMN "license_tier" SET DEFAULT 'community';

DROP TYPE "license_tier_legacy";
