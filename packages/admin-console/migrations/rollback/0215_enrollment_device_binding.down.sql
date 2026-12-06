DROP INDEX IF EXISTS "agent_reg_enrollment_activation_idx";
--> statement-breakpoint
ALTER TABLE "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_enrollment_activation_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_registration" DROP COLUMN IF EXISTS "enrollment_activation_id";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_revoked_feed_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_token_created_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_tenant_status_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_device_key_idx";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_revoked_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_status_check";
--> statement-breakpoint
ALTER TABLE "enrollment_activation"
  DROP COLUMN IF EXISTS "status",
  DROP COLUMN IF EXISTS "device_key_pub",
  DROP COLUMN IF EXISTS "device_key_thumbprint",
  DROP COLUMN IF EXISTS "revoked_at",
  DROP COLUMN IF EXISTS "revoked_by",
  DROP COLUMN IF EXISTS "unenrolled_at",
  DROP COLUMN IF EXISTS "last_heartbeat_at";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_revoked_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_bulk_limits_check";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_class_check";
--> statement-breakpoint
UPDATE "enrollment_token" SET "revoked" = true WHERE "revoked" = false;
--> statement-breakpoint
ALTER TABLE "enrollment_token"
  DROP COLUMN IF EXISTS "token_class",
  DROP COLUMN IF EXISTS "enrollment_key_enc",
  DROP COLUMN IF EXISTS "hourly_cap",
  DROP COLUMN IF EXISTS "usage_alerted_at",
  DROP COLUMN IF EXISTS "revoked_at",
  DROP COLUMN IF EXISTS "revoked_by";
--> statement-breakpoint
ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "token_hash" varchar(128);
--> statement-breakpoint
ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "token_enc" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_token_hash_idx" ON "enrollment_token" ("token_hash");
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0215_enrollment_device_binding';
