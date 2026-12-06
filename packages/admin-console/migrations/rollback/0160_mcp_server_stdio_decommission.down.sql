ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_type_remote_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "type" SET DEFAULT 'local';
--> statement-breakpoint

UPDATE "mcp_server"
SET "type" = "original_type",
    "name" = "original_name",
    "original_name" = NULL,
    "original_type" = NULL,
    "enabled" = true,
    "approval_state" = 'draft',
    "archived_reason" = NULL
WHERE "archived_reason" = 'stdio_decommissioned'
  AND "original_type" IS NOT NULL
  AND "original_name" IS NOT NULL;
--> statement-breakpoint

UPDATE "mcp_server"
SET "type" = "original_type",
    "original_type" = NULL
WHERE "archived_reason" IS NULL AND "original_type" = 'sse';
--> statement-breakpoint

DELETE FROM "__migration_marker" WHERE "marker" = '0160_mcp_server_stdio_decommission';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0160_mcp_server_stdio_decommission';
