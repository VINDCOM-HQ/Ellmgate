DROP POLICY IF EXISTS "integration_access_key_tenant_isolation" ON "integration_access_key";

ALTER TABLE "integration_access_key" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "integration_access_key" DISABLE ROW LEVEL SECURITY;

ALTER TABLE "integration_access_key"
  DROP COLUMN IF EXISTS "rotated_at";

DELETE FROM "__migrations" WHERE "name" = '0169_integration_access_key_rotation';
