CREATE OR REPLACE FUNCTION "ellmgate_tenant_rls_check"(p_tenant_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT current_setting('app.rls_bypass', true) = 'true'
    OR p_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE "mcp_server" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_server'::regclass
      AND polname = 'mcp_server_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_server_tenant_isolation" ON "mcp_server"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_oauth_client" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_oauth_client'::regclass
      AND polname = 'mcp_oauth_client_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_oauth_client_tenant_isolation" ON "mcp_oauth_client"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_authorization_server" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_authorization_server'::regclass
      AND polname = 'mcp_authorization_server_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_authorization_server_tenant_isolation" ON "mcp_authorization_server"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_server_discovery" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_server_discovery'::regclass
      AND polname = 'mcp_server_discovery_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_server_discovery_tenant_isolation" ON "mcp_server_discovery"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_server_connection" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_server_connection'::regclass
      AND polname = 'mcp_server_connection_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_server_connection_tenant_isolation" ON "mcp_server_connection"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_tool" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_tool'::regclass
      AND polname = 'mcp_tool_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_tool_tenant_isolation" ON "mcp_tool"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_server_grant" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_server_grant'::regclass
      AND polname = 'mcp_server_grant_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_server_grant_tenant_isolation" ON "mcp_server_grant"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "mcp_tool_grant" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.mcp_tool_grant'::regclass
      AND polname = 'mcp_tool_grant_tenant_isolation'
  ) THEN
    CREATE POLICY "mcp_tool_grant_tenant_isolation" ON "mcp_tool_grant"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
