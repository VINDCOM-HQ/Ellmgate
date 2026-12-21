DO $mig$
BEGIN
  CREATE TABLE IF NOT EXISTS "integration_key_policy" (
    "id" uuid PRIMARY KEY NOT NULL,
    "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
    "label" varchar(255) NOT NULL,
    "role_ids" jsonb NOT NULL,
    "allowed_model_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "mcp_server_names" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "rate_limit_rpm" integer,
    "expires_in_hours" integer NOT NULL,
    "enabled" boolean NOT NULL DEFAULT true,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "integration_key_policy_binding_uniq" UNIQUE ("tenant_id", "id"),
    CONSTRAINT "integration_key_policy_role_ids_check"
      CHECK (jsonb_typeof("role_ids") = 'array' AND jsonb_array_length("role_ids") > 0),
    CONSTRAINT "integration_key_policy_models_check" CHECK (jsonb_typeof("allowed_model_ids") = 'array'),
    CONSTRAINT "integration_key_policy_mcp_servers_check" CHECK (jsonb_typeof("mcp_server_names") = 'array'),
    CONSTRAINT "integration_key_policy_rate_limit_check" CHECK ("rate_limit_rpm" BETWEEN 1 AND 10000),
    CONSTRAINT "integration_key_policy_expiry_check" CHECK ("expires_in_hours" > 0)
  );

  CREATE TABLE IF NOT EXISTS "integration_key_approval" (
    "id" uuid PRIMARY KEY NOT NULL,
    "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
    "policy_id" uuid NOT NULL,
    "user_id" uuid NOT NULL,
    "enabled" boolean NOT NULL DEFAULT true,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "integration_key_approval_binding_uniq" UNIQUE ("tenant_id", "id", "user_id"),
    CONSTRAINT "integration_key_approval_policy_fk"
      FOREIGN KEY ("tenant_id", "policy_id") REFERENCES "integration_key_policy"("tenant_id", "id"),
    CONSTRAINT "integration_key_approval_user_fk"
      FOREIGN KEY ("user_id", "tenant_id") REFERENCES "user"("id", "tenant_id") ON DELETE CASCADE
  );

  CREATE UNIQUE INDEX IF NOT EXISTS "integration_key_approval_active_idx"
    ON "integration_key_approval" ("tenant_id", "policy_id", "user_id") WHERE "enabled" = true;
  CREATE INDEX IF NOT EXISTS "integration_key_approval_policy_idx"
    ON "integration_key_approval" ("tenant_id", "policy_id");
  CREATE INDEX IF NOT EXISTS "integration_key_approval_user_idx"
    ON "integration_key_approval" ("user_id", "tenant_id");

  ALTER TABLE "integration_key_policy" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "integration_key_policy" FORCE ROW LEVEL SECURITY;
  ALTER TABLE "integration_key_approval" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "integration_key_approval" FORCE ROW LEVEL SECURITY;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'integration_key_policy'::regclass AND polname = 'integration_key_policy_tenant_isolation'
  ) THEN
    CREATE POLICY "integration_key_policy_tenant_isolation" ON "integration_key_policy"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'integration_key_approval'::regclass AND polname = 'integration_key_approval_tenant_isolation'
  ) THEN
    CREATE POLICY "integration_key_approval_tenant_isolation" ON "integration_key_approval"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;

  CREATE OR REPLACE FUNCTION "integration_key_reject_reenable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $function$
  BEGIN
    RAISE EXCEPTION 'A disabled integration key policy or approval cannot be re-enabled' USING ERRCODE = '23514';
  END
  $function$;

  CREATE OR REPLACE TRIGGER "integration_key_policy_no_reenable"
    BEFORE UPDATE OF "enabled" ON "integration_key_policy"
    FOR EACH ROW WHEN (OLD."enabled" = false AND NEW."enabled" = true)
    EXECUTE FUNCTION "integration_key_reject_reenable"();
  CREATE OR REPLACE TRIGGER "integration_key_approval_no_reenable"
    BEFORE UPDATE OF "enabled" ON "integration_key_approval"
    FOR EACH ROW WHEN (OLD."enabled" = false AND NEW."enabled" = true)
    EXECUTE FUNCTION "integration_key_reject_reenable"();

  CREATE OR REPLACE FUNCTION "integration_key_reject_approval_binding_change"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $function$
  BEGIN
    RAISE EXCEPTION 'An integration key approval cannot change its integration, deployment or user'
      USING ERRCODE = '23514';
  END
  $function$;

  CREATE OR REPLACE TRIGGER "integration_key_approval_keep_binding"
    BEFORE UPDATE OF "tenant_id", "policy_id", "user_id" ON "integration_key_approval"
    FOR EACH ROW WHEN (
      OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id"
      OR OLD."policy_id" IS DISTINCT FROM NEW."policy_id"
      OR OLD."user_id" IS DISTINCT FROM NEW."user_id"
    )
    EXECUTE FUNCTION "integration_key_reject_approval_binding_change"();

  ALTER TABLE "integration_access_key" ADD COLUMN IF NOT EXISTS "approval_id" uuid;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'integration_access_key'::regclass AND conname = 'integration_access_key_approval_fk'
  ) THEN
    ALTER TABLE "integration_access_key"
      ADD CONSTRAINT "integration_access_key_approval_fk"
        FOREIGN KEY ("tenant_id", "approval_id", "assigned_user_id")
        REFERENCES "integration_key_approval"("tenant_id", "id", "user_id");
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'integration_access_key'::regclass AND conname = 'integration_access_key_approval_owner_check'
  ) THEN
    ALTER TABLE "integration_access_key"
      ADD CONSTRAINT "integration_access_key_approval_owner_check"
        CHECK ("approval_id" IS NULL OR (
          "service_account_id" IS NULL AND "assigned_user_id" IS NOT NULL AND "assigned_user_id" = "acting_user_id"
        ));
  END IF;

  CREATE INDEX IF NOT EXISTS "integration_access_key_approval_idx" ON "integration_access_key" ("tenant_id", "approval_id");
END
$mig$;
