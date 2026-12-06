-- Recreate sast_provider with full schema
-- (fixes DBs where db:push created the table with an incomplete column set)
DROP TABLE IF EXISTS "sast_provider" CASCADE;
--> statement-breakpoint
CREATE TABLE "sast_provider" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "scanner_type" varchar(32) NOT NULL,
  "base_url" text NOT NULL,
  "auth_config_encrypted" text NOT NULL,
  "allowed_role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allowed_operations" jsonb NOT NULL DEFAULT '["read"]'::jsonb,
  "enabled" boolean NOT NULL DEFAULT true,
  "region" varchar(32),
  "tenant_name" varchar(128),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sast_provider_tenant_name_idx" ON "sast_provider" ("tenant_id", "name");
