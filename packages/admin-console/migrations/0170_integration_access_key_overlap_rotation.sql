ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "previous_token_hash" varchar(128),
  ADD COLUMN IF NOT EXISTS "previous_token_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "integration_access_key"
  DROP CONSTRAINT IF EXISTS "integration_access_key_previous_token_pair_check";
--> statement-breakpoint
ALTER TABLE "integration_access_key"
  ADD CONSTRAINT "integration_access_key_previous_token_pair_check"
  CHECK (("previous_token_hash" IS NULL) = ("previous_token_expires_at" IS NULL));
