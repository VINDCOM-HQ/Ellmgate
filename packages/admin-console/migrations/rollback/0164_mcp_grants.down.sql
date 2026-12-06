DROP TRIGGER IF EXISTS "mcp_tool_grant_bump_tenant_policy_revision" ON "mcp_tool_grant";
--> statement-breakpoint

DROP TRIGGER IF EXISTS "mcp_server_grant_bump_tenant_policy_revision" ON "mcp_server_grant";
--> statement-breakpoint

DROP TABLE IF EXISTS "mcp_tool_grant";
--> statement-breakpoint

DROP TABLE IF EXISTS "mcp_server_grant";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0164_mcp_grants';
