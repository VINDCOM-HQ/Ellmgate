CREATE TABLE IF NOT EXISTS "hooks_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(100) NOT NULL,
  "event" varchar(20) NOT NULL,
  "tool_pattern" varchar(200) NOT NULL,
  "file_glob" varchar(500),
  "command" text NOT NULL,
  "timeout" integer NOT NULL DEFAULT 10000,
  "action" varchar(20) NOT NULL DEFAULT 'continue',
  "enabled" boolean NOT NULL DEFAULT true,
  "order" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "hooks_config_tenant_name_uniq" UNIQUE("tenant_id", "name")
);
