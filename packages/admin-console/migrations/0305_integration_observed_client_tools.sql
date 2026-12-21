DO $mig$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "integration_access_key_tenant_key_uidx"
    ON "integration_access_key" ("tenant_id", "id");

  CREATE TABLE IF NOT EXISTS "integration_observed_client_tool" (
    "tenant_id" uuid NOT NULL,
    "integration_access_key_id" uuid NOT NULL,
    "name" varchar(64) NOT NULL,
    "first_seen_at" timestamptz NOT NULL DEFAULT now(),
    "last_seen_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "integration_observed_client_tool_pk" PRIMARY KEY ("tenant_id", "integration_access_key_id", "name"),
    CONSTRAINT "integration_observed_client_tool_key_fk" FOREIGN KEY ("tenant_id", "integration_access_key_id")
      REFERENCES "integration_access_key" ("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "integration_observed_client_tool_name_check"
      CHECK ("name" <> '' AND "name" COLLATE "C" !~ '[^A-Za-z0-9_-]'),
    CONSTRAINT "integration_observed_client_tool_time_check" CHECK ("last_seen_at" >= "first_seen_at")
  );

  ALTER TABLE "integration_observed_client_tool" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "integration_observed_client_tool" FORCE ROW LEVEL SECURITY;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'integration_observed_client_tool'::regclass
      AND polname = 'integration_observed_client_tool_tenant_isolation'
  ) THEN
    CREATE POLICY "integration_observed_client_tool_tenant_isolation" ON "integration_observed_client_tool"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
