ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "self_rotation_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "rotation_interval_hours" integer;
--> statement-breakpoint
ALTER TABLE "integration_access_key"
  DROP CONSTRAINT IF EXISTS "integration_access_key_rotation_interval_check";
--> statement-breakpoint
ALTER TABLE "integration_access_key"
  ADD CONSTRAINT "integration_access_key_rotation_interval_check"
  CHECK ("rotation_interval_hours" IS NULL OR "rotation_interval_hours" BETWEEN 24 AND 8760);
