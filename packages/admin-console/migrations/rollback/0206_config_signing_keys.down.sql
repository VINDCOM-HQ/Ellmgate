DROP TABLE IF EXISTS "config_signing_key";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret_rotated_at";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "config_signing_secret_prev_enc";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0206_config_signing_keys';
