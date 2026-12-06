ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "rotated_at" timestamp with time zone;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ellmgate_tenant_rls_check"(p_tenant_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT current_setting('app.rls_bypass', true) = 'true'
    OR p_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE "integration_access_key" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.integration_access_key'::regclass
      AND polname = 'integration_access_key_tenant_isolation'
  ) THEN
    CREATE POLICY "integration_access_key_tenant_isolation" ON "integration_access_key"
    FOR ALL
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.integration_access_key'::regclass
      AND polname = 'integration_access_key_tenant_isolation'
  ) THEN
    ALTER POLICY "integration_access_key_tenant_isolation" ON "integration_access_key"
    TO public
    USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
