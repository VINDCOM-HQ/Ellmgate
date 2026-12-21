DO $mig$
BEGIN
  CREATE TABLE IF NOT EXISTS "integration_service_account" (
    "id" uuid PRIMARY KEY NOT NULL,
    "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
    "acting_user_id" uuid NOT NULL,
    "label" varchar(255) NOT NULL,
    "enabled" boolean NOT NULL DEFAULT true,
    "created_by" uuid NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "integration_service_account_acting_user_uniq" UNIQUE ("tenant_id", "acting_user_id"),
    CONSTRAINT "integration_service_account_binding_uniq" UNIQUE ("tenant_id", "id", "acting_user_id"),
    CONSTRAINT "integration_service_account_acting_user_fk"
      FOREIGN KEY ("acting_user_id", "tenant_id") REFERENCES "user"("id", "tenant_id") ON DELETE CASCADE
  );

  ALTER TABLE "integration_service_account" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "integration_service_account" FORCE ROW LEVEL SECURITY;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'integration_service_account'::regclass
      AND polname = 'integration_service_account_tenant_isolation'
  ) THEN
    CREATE POLICY "integration_service_account_tenant_isolation" ON "integration_service_account"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;

  ALTER TABLE "integration_access_key" ADD COLUMN IF NOT EXISTS "service_account_id" uuid;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'integration_access_key'::regclass
      AND conname = 'integration_access_key_service_account_fk'
  ) THEN
    ALTER TABLE "integration_access_key"
      ADD CONSTRAINT "integration_access_key_service_account_fk"
        FOREIGN KEY ("tenant_id", "service_account_id", "acting_user_id")
        REFERENCES "integration_service_account"("tenant_id", "id", "acting_user_id");
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'integration_access_key'::regclass
      AND conname = 'integration_access_key_service_account_owner_check'
  ) THEN
    ALTER TABLE "integration_access_key"
      ADD CONSTRAINT "integration_access_key_service_account_owner_check"
        CHECK ("service_account_id" IS NULL OR "assigned_user_id" IS NULL);
  END IF;

  CREATE INDEX IF NOT EXISTS "integration_access_key_service_account_idx"
    ON "integration_access_key" ("tenant_id", "service_account_id");
END
$mig$;
