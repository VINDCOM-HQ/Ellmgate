CREATE TABLE IF NOT EXISTS "advisor_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "sensitivity" text NOT NULL DEFAULT 'balanced',
  "check_categories" jsonb NOT NULL DEFAULT '["hallucinations", "logic_errors", "security_risks", "destructive_ops"]'::jsonb,
  "safe_command_categories" jsonb NOT NULL DEFAULT '["network_diagnostics", "system_info", "dev_tools", "file_inspection", "package_managers"]'::jsonb,
  "model" text,
  "max_tokens" integer NOT NULL DEFAULT 200,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "advisor_config_tenant_id_unique" UNIQUE("tenant_id")
);
