CREATE TABLE IF NOT EXISTS "ticket_provider" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "provider_type" varchar(16) NOT NULL,
  "base_url" text NOT NULL,
  "auth_config_encrypted" text NOT NULL,
  "allowed_role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allowed_operations" jsonb NOT NULL DEFAULT '["read","write","search"]'::jsonb,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "ticket_provider_tenant_name_idx" ON "ticket_provider" ("tenant_id", "name");
