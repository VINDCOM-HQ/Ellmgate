CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0160_mcp_server_stdio_decommission') THEN
    RETURN;
  END IF;

  UPDATE "mcp_server"
  SET "approval_state" = CASE WHEN "enabled" THEN 'approved' ELSE 'draft' END
  WHERE "approval_state" = 'draft';

  UPDATE "mcp_server"
  SET "credential_mode" = 'tenant_shared'
  WHERE "credential_mode" = 'none'
    AND (
      "secrets_enc" IS NOT NULL
      OR "headers_enc" IS NOT NULL
      OR "secrets" <> '{}'::jsonb
      OR "headers" <> '{}'::jsonb
    );

  UPDATE "mcp_server"
  SET "original_type" = coalesce("original_type", "type"),
      "type" = 'remote'
  WHERE "type" = 'sse';

  UPDATE "mcp_server"
  SET "original_name" = coalesce("original_name", "name"),
      "original_type" = coalesce("original_type", "type"),
      "name" = left("name", 96) || '-archived-' || left("id"::text, 8),
      "type" = 'remote',
      "enabled" = false,
      "approval_state" = 'archived',
      "archived_reason" = 'stdio_decommissioned'
  WHERE "type" <> 'remote';

  INSERT INTO "__migration_marker" ("marker") VALUES ('0160_mcp_server_stdio_decommission');
END $mig$;
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "type" SET DEFAULT 'remote';
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_type_remote_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    BEGIN
      ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_type_remote_check" CHECK ("type" = 'remote');
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Skipped mcp_server_type_remote_check: non-remote rows remain -- run the MCP stdio pre-flight report, resolve them, then restart';
    END;
  END IF;
END $mig$;
