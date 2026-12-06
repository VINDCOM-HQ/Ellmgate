DROP TRIGGER IF EXISTS "mcp_server_slug_immutable" ON "mcp_server";
--> statement-breakpoint

DROP TRIGGER IF EXISTS "mcp_server_slug_default" ON "mcp_server";
--> statement-breakpoint

DROP FUNCTION IF EXISTS "ellmgate_mcp_server_slug_immutable"();
--> statement-breakpoint

DROP FUNCTION IF EXISTS "ellmgate_mcp_server_slug_default"();
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_slug_shape_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "slug" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "slug" DROP DEFAULT;
--> statement-breakpoint

DROP INDEX IF EXISTS "mcp_server_tenant_slug_uniq";
--> statement-breakpoint

DROP INDEX IF EXISTS "mcp_server_tenant_name_uniq";
--> statement-breakpoint

UPDATE "mcp_server"
SET "name" = "original_name",
    "original_name" = NULL,
    "enabled" = true,
    "approval_state" = 'draft',
    "archived_reason" = NULL
WHERE "archived_reason" = 'duplicate_name' AND "original_name" IS NOT NULL;
--> statement-breakpoint

DELETE FROM "__migration_marker" WHERE "marker" = '0159_mcp_server_identity_repair';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0159_mcp_server_identity_repair';
