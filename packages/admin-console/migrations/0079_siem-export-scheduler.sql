ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "siem_export_enabled" boolean NOT NULL DEFAULT false;
ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "siem_export_webhook_url" varchar(2048);
ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "siem_export_interval_minutes" integer NOT NULL DEFAULT 60;
