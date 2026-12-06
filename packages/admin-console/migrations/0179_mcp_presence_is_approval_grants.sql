CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0179_mcp_presence_is_approval_grants') THEN
    RETURN;
  END IF;

  PERFORM set_config('app.rls_bypass', 'true', true);

  UPDATE "mcp_tool"
  SET "approval_state" = 'approved',
      "approved_definition_hash" = "definition_hash"
  WHERE "approval_state" = 'pending'
    AND "approved_definition_hash" IS NULL
    AND "removed_at" IS NULL;

  INSERT INTO "mcp_server_grant" (
    "tenant_id",
    "mcp_server_id",
    "principal_type",
    "effect",
    "pinned_catalogue_hash",
    "pinned_catalogue_version",
    "enabled",
    "reason"
  )
  SELECT
    s."tenant_id",
    s."id",
    'tenant_default',
    'allow',
    CASE
      WHEN d."catalogue_hash" ~ '^[a-f0-9]{64}$' THEN d."catalogue_hash"
      ELSE repeat('0', 64)
    END,
    GREATEST(coalesce(d."catalogue_version", 0), coalesce(t."max_first_seen", 0)),
    true,
    'Configured in the Admin Console, so available to this tenant'
  FROM "mcp_server" s
  LEFT JOIN "mcp_server_discovery" d
    ON d."tenant_id" = s."tenant_id" AND d."mcp_server_id" = s."id"
  LEFT JOIN LATERAL (
    SELECT max(mt."first_seen_catalogue_version") AS max_first_seen
    FROM "mcp_tool" mt
    WHERE mt."tenant_id" = s."tenant_id"
      AND mt."mcp_server_id" = s."id"
      AND mt."removed_at" IS NULL
  ) t ON true
  WHERE s."approval_state" <> 'archived'
    AND NOT EXISTS (
      SELECT 1 FROM "mcp_server_grant" g
      WHERE g."tenant_id" = s."tenant_id"
        AND g."mcp_server_id" = s."id"
        AND g."principal_type" = 'tenant_default'
    );

  INSERT INTO "__migration_marker" ("marker") VALUES ('0179_mcp_presence_is_approval_grants');
END $mig$;
