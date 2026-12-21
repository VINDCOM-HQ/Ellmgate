CREATE TABLE IF NOT EXISTS "release_catalog" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "edition" varchar(16) NOT NULL CHECK ("edition" IN ('community', 'enterprise')),
  "channel" varchar(8) NOT NULL CHECK ("channel" IN ('stable', 'beta')),
  "revision" bigint NOT NULL CHECK ("revision" BETWEEN 1 AND 9007199254740991),
  "payload_hash" varchar(64) NOT NULL CHECK ("payload_hash" ~ '^[a-f0-9]{64}$'),
  "signed" text NOT NULL CHECK (length("signed") <= 98304),
  PRIMARY KEY ("tenant_id", "edition", "channel")
);

ALTER TABLE "release_catalog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "release_catalog" FORCE ROW LEVEL SECURITY;

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'release_catalog' AND policyname = 'release_catalog_tenant_isolation'
  ) THEN
    CREATE POLICY "release_catalog_tenant_isolation" ON "release_catalog"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;

ALTER TABLE "update_dismissed" ALTER COLUMN "version" TYPE varchar(64);
ALTER TABLE "update_dismissed" DROP CONSTRAINT IF EXISTS "update_dismissed_component_check";
ALTER TABLE "update_dismissed" ADD CONSTRAINT "update_dismissed_component_check"
  CHECK ("component" IN ('tui', 'admin_console', 'gateway', 'web_ui'));
