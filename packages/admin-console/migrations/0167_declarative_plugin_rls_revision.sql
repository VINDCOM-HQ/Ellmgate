CREATE OR REPLACE FUNCTION "ellmgate_tenant_rls_check"(p_tenant_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT current_setting('app.rls_bypass', true) = 'true'
    OR p_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE "declarative_plugin" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "declarative_plugin" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.declarative_plugin'::regclass
      AND polname = 'declarative_plugin_tenant_isolation'
  ) THEN
    CREATE POLICY "declarative_plugin_tenant_isolation" ON "declarative_plugin"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.declarative_plugin'::regclass
      AND tgname = 'declarative_plugin_bump_tenant_policy_revision'
  ) THEN
    CREATE TRIGGER "declarative_plugin_bump_tenant_policy_revision"
    AFTER INSERT OR UPDATE OR DELETE ON "declarative_plugin"
    FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
END $$;
