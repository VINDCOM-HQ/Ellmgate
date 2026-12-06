CREATE TABLE IF NOT EXISTS "app_data_migration" (
  "name" varchar(128) PRIMARY KEY NOT NULL,
  "completed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "audit_signing_key" varchar(128);
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret" varchar(128);
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret_enc" text;
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret_prev_enc" text;
--> statement-breakpoint

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret_rotated_at" timestamptz;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0269_tenant_master_secret_removed';
