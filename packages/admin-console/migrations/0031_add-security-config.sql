CREATE TABLE IF NOT EXISTS "security_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "secret_scanning" jsonb NOT NULL DEFAULT '{"enabled": true, "action": "redact"}'::jsonb,
  "injection_detection" jsonb NOT NULL DEFAULT '{"enabled": true, "action": "warn", "sensitivity": "medium"}'::jsonb,
  "vulnerability_scanning" jsonb NOT NULL DEFAULT '{"enabled": true, "action": "audit"}'::jsonb,
  "canary_tokens" jsonb NOT NULL DEFAULT '{"enabled": false}'::jsonb,
  "custom_patterns" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "security_config_tenant_id_unique" UNIQUE("tenant_id")
);
