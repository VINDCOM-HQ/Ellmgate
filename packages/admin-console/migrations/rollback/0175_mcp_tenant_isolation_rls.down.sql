DROP POLICY IF EXISTS "mcp_server_tenant_isolation" ON "mcp_server";
--> statement-breakpoint
ALTER TABLE "mcp_server" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_oauth_client_tenant_isolation" ON "mcp_oauth_client";
--> statement-breakpoint
ALTER TABLE "mcp_oauth_client" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_authorization_server_tenant_isolation" ON "mcp_authorization_server";
--> statement-breakpoint
ALTER TABLE "mcp_authorization_server" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_server_discovery_tenant_isolation" ON "mcp_server_discovery";
--> statement-breakpoint
ALTER TABLE "mcp_server_discovery" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_server_connection_tenant_isolation" ON "mcp_server_connection";
--> statement-breakpoint
ALTER TABLE "mcp_server_connection" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_tool_tenant_isolation" ON "mcp_tool";
--> statement-breakpoint
ALTER TABLE "mcp_tool" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_server_grant_tenant_isolation" ON "mcp_server_grant";
--> statement-breakpoint
ALTER TABLE "mcp_server_grant" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "mcp_tool_grant_tenant_isolation" ON "mcp_tool_grant";
--> statement-breakpoint
ALTER TABLE "mcp_tool_grant" DISABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0175_mcp_tenant_isolation_rls';
