ALTER TABLE IF EXISTS "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_execution_kinds_shape";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "execution_reported_at";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "execution_kinds";
--> statement-breakpoint
ALTER TABLE IF EXISTS "agent_registration" DROP COLUMN IF EXISTS "execution_elevated";
--> statement-breakpoint
DO $mig$
BEGIN
  IF to_regclass('public.elevated_execution_entry') IS NOT NULL THEN
    DROP POLICY IF EXISTS "elevated_execution_entry_tenant_isolation" ON "elevated_execution_entry";
    ALTER TABLE "elevated_execution_entry" NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE "elevated_execution_entry" DISABLE ROW LEVEL SECURITY;
  END IF;
END
$mig$;
--> statement-breakpoint

DROP TABLE IF EXISTS "elevated_execution_entry";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0301_elevated_execution';
