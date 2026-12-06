ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret_rotated_at";
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret_prev_enc";
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret_enc";
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret";
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "audit_signing_key";
--> statement-breakpoint

DROP TABLE IF EXISTS "app_data_migration";
