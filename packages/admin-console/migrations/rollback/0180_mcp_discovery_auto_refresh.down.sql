DROP INDEX IF EXISTS "mcp_server_discovery_next_attempt_idx";
--> statement-breakpoint

ALTER TABLE "mcp_server_discovery" DROP CONSTRAINT IF EXISTS "mcp_server_discovery_failure_count_check";
--> statement-breakpoint

ALTER TABLE "mcp_server_discovery" DROP COLUMN IF EXISTS "consecutive_failure_count";
--> statement-breakpoint

ALTER TABLE "mcp_server_discovery" DROP COLUMN IF EXISTS "next_attempt_at";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0180_mcp_discovery_auto_refresh';
