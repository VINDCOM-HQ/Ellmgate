CREATE TABLE IF NOT EXISTS "gateway_mcp_tool_allowlist" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "integration_access_key_id" uuid NOT NULL REFERENCES "integration_access_key"("id") ON DELETE CASCADE,
  "capability_kind" text NOT NULL,
  "capability_name_normalised" varchar(128) NOT NULL,
  "is_allowed" boolean NOT NULL DEFAULT true,
  "enabled" boolean NOT NULL DEFAULT true,
  "policy_version" text NOT NULL DEFAULT 'mcp-allowlist-v1',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "gateway_mcp_tool_allowlist_kind_check" CHECK (
    "capability_kind" IN ('mcp_tool', 'function_tool')
  ),
  CONSTRAINT "gateway_mcp_tool_allowlist_name_check" CHECK (
    char_length(trim("capability_name_normalised")) > 0
    AND char_length("capability_name_normalised") <= 128
    AND "capability_name_normalised" = lower("capability_name_normalised")
    AND "capability_name_normalised" !~ '[^a-z0-9_./:-]'
    AND "capability_name_normalised" !~ '\.\.'
    AND "capability_name_normalised" !~ '^[/.]'
  ),
  CONSTRAINT "gateway_mcp_tool_allowlist_tenant_key_cap_uniq" UNIQUE (
    "tenant_id",
    "integration_access_key_id",
    "capability_kind",
    "capability_name_normalised"
  )
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_mcp_tool_allowlist_tenant_key_idx"
  ON "gateway_mcp_tool_allowlist" ("tenant_id", "integration_access_key_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "gateway_mcp_tool_allowlist_tenant_key_enabled_idx"
  ON "gateway_mcp_tool_allowlist" ("tenant_id", "integration_access_key_id", "enabled", "is_allowed");
