DROP TRIGGER IF EXISTS "mcp_tool_bump_tenant_policy_revision" ON "mcp_tool";
--> statement-breakpoint

DROP TABLE IF EXISTS "mcp_tool";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0163_mcp_tool';
