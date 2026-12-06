CREATE TABLE IF NOT EXISTS "config_signing_key" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "kid" varchar(32) NOT NULL,
  "public_key" text NOT NULL,
  "private_key_enc" text NOT NULL,
  "status" varchar(16) NOT NULL,
  "endorsement" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "activated_at" timestamptz,
  "retired_at" timestamptz
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_signing_key_status_check') THEN
    ALTER TABLE "config_signing_key" ADD CONSTRAINT "config_signing_key_status_check"
      CHECK ("status" IN ('active', 'next', 'retired'));
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "config_signing_key_kid_idx" ON "config_signing_key" ("kid");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "config_signing_key_one_active_idx" ON "config_signing_key" ("tenant_id") WHERE "status" = 'active';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "config_signing_key_one_next_idx" ON "config_signing_key" ("tenant_id") WHERE "status" = 'next';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "config_signing_key_tenant_created_idx" ON "config_signing_key" ("tenant_id", "created_at");
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret_prev_enc" text;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "config_signing_secret_rotated_at" timestamptz;
