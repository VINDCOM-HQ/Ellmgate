ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "siem_export_signing_secret_enc" text;
--> statement-breakpoint
ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "siem_export_signing_secret_rotated_at" timestamp with time zone;
