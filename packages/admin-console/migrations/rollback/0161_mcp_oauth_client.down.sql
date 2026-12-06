ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_oauth_client_required_check";
--> statement-breakpoint

ALTER TABLE "mcp_server" DROP CONSTRAINT IF EXISTS "mcp_server_oauth_client_fk";
--> statement-breakpoint

DROP TABLE IF EXISTS "mcp_authorization_server";
--> statement-breakpoint

DROP TABLE IF EXISTS "mcp_oauth_client";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0161_mcp_oauth_client';
