ALTER TABLE "security_config" DROP COLUMN IF EXISTS "siem_export_signing_secret_rotated_at";
--> statement-breakpoint
ALTER TABLE "security_config" DROP COLUMN IF EXISTS "siem_export_signing_secret_enc";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0250_siem_export_signing_secret';
