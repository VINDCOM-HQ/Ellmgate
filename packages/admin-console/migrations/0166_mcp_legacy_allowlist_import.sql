CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0166_mcp_legacy_allowlist_import') THEN
    RETURN;
  END IF;

  IF to_regclass('public.gateway_mcp_tool_allowlist') IS NULL OR to_regclass('public.mcp_tool') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO "mcp_tool_grant" (
    "tenant_id",
    "mcp_tool_id",
    "principal_type",
    "principal_integration_access_key_id",
    "effect",
    "enabled",
    "reason"
  )
  SELECT legacy."tenant_id",
         tool."id",
         'integration_access_key',
         legacy."integration_access_key_id",
         CASE WHEN legacy."is_allowed" THEN 'allow' ELSE 'deny' END,
         CASE WHEN legacy."is_allowed" THEN legacy."enabled" ELSE true END,
         'legacy_gateway_mcp_tool_allowlist_import'
  FROM "gateway_mcp_tool_allowlist" legacy
  JOIN "mcp_tool" tool
    ON tool."tenant_id" = legacy."tenant_id"
   AND lower(tool.wire_name) = legacy."capability_name_normalised"
   AND tool."removed_at" IS NULL
  WHERE legacy."capability_kind" = 'mcp_tool'
  ON CONFLICT DO NOTHING;

  INSERT INTO "__migration_marker" ("marker") VALUES ('0166_mcp_legacy_allowlist_import');
END $mig$;
