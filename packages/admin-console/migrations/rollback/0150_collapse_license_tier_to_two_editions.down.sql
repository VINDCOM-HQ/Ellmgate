ALTER TABLE "tenant" ALTER COLUMN "license_tier" DROP DEFAULT;

ALTER TYPE "license_tier" RENAME TO "license_tier_two_edition";

CREATE TYPE "license_tier" AS ENUM ('free', 'community', 'enterprise');

ALTER TABLE "tenant"
  ALTER COLUMN "license_tier" TYPE "license_tier"
  USING "license_tier"::text::"license_tier";

UPDATE "tenant" SET "license_tier" = 'free' WHERE "license_key_enc" IS NULL;

ALTER TABLE "tenant" ALTER COLUMN "license_tier" SET DEFAULT 'free';

DROP TYPE "license_tier_two_edition";
