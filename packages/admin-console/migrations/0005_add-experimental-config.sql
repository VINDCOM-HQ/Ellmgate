CREATE TABLE IF NOT EXISTS "experimental_config" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "batch_tool" boolean NOT NULL DEFAULT false,
  "mcp_timeout" integer,
  "primary_tools" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "disable_paste_summary" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "experimental_config_tenant_id_unique" UNIQUE("tenant_id")
);
