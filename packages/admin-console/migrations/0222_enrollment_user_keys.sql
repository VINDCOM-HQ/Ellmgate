CREATE OR REPLACE FUNCTION enrollment_deployment_check(p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenant WHERE id = p_tenant_id AND is_deployment_tenant = true)
    AND (
      NULLIF(current_setting('app.tenant_id', true), '') IS NULL
      OR p_tenant_id::text = current_setting('app.tenant_id', true)
    )
$$;
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "mak_pub" jsonb;
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "mak_thumbprint" varchar(43);
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "mak_protection" varchar(16);
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "mak_registered_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "user_key_cap" integer;
--> statement-breakpoint
ALTER TABLE "enrollment_activation" ADD COLUMN IF NOT EXISTS "scope" varchar(16);
--> statement-breakpoint
ALTER TABLE "enrollment_token" ADD COLUMN IF NOT EXISTS "mak_requirement" varchar(16) NOT NULL DEFAULT 'optional';
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "require_enrolled_device" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "user_key_cap_default" integer NOT NULL DEFAULT 25;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "user_key_dormant_days" integer NOT NULL DEFAULT 90;
--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "attestation_max_age_hours" integer NOT NULL DEFAULT 24;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_activation_mak_check') THEN
    ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_mak_check" CHECK (
      ("mak_pub" IS NULL) = ("mak_thumbprint" IS NULL)
      AND ("mak_thumbprint" IS NULL) = ("mak_registered_at" IS NULL)
      AND ("mak_thumbprint" IS NULL) = ("mak_protection" IS NULL)
      AND ("mak_protection" IS NULL OR "mak_protection" IN ('tpm', 'software'))
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_activation_user_key_cap_check') THEN
    ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_user_key_cap_check"
      CHECK ("user_key_cap" IS NULL OR "user_key_cap" BETWEEN 1 AND 1000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_activation_scope_check') THEN
    ALTER TABLE "enrollment_activation" ADD CONSTRAINT "enrollment_activation_scope_check"
      CHECK ("scope" IS NULL OR "scope" IN ('machine', 'user'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_token_mak_requirement_check') THEN
    ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_mak_requirement_check"
      CHECK ("mak_requirement" IN ('optional', 'required'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_user_key_settings_check') THEN
    ALTER TABLE "tenant" ADD CONSTRAINT "tenant_user_key_settings_check" CHECK (
      "user_key_cap_default" BETWEEN 1 AND 1000
      AND "user_key_dormant_days" BETWEEN 7 AND 365
      AND "attestation_max_age_hours" BETWEEN 1 AND 168
    );
  END IF;
END
$mig$;
--> statement-breakpoint
UPDATE "enrollment_activation" AS a
SET "scope" = CASE WHEN a."mak_thumbprint" IS NOT NULL OR t."token_class" = 'bulk' THEN 'machine' ELSE 'user' END
FROM "enrollment_token" AS t
WHERE t."id" = a."token_id"
  AND a."scope" IS NULL
  AND (a."mak_thumbprint" IS NOT NULL OR t."token_class" IN ('bulk', 'link'));
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_activation_mak_idx"
  ON "enrollment_activation" ("mak_thumbprint")
  WHERE "mak_thumbprint" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_activation_id_tenant_idx"
  ON "enrollment_activation" ("id", "tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enrollment_user_key" (
  "id" uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "activation_id" uuid NOT NULL,
  "user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "os_account" varchar(43) NOT NULL,
  "key_pub" varchar(43) NOT NULL,
  "key_thumbprint" varchar(43) NOT NULL,
  "binding" varchar(16) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "status_reason" varchar(32),
  "attested_at" timestamp with time zone,
  "last_seen_at" timestamp with time zone,
  "superseded_by" uuid REFERENCES "enrollment_user_key"("id") ON DELETE SET NULL,
  "closed_at" timestamp with time zone,
  "closed_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "platform" varchar(16),
  "agent_version" varchar(64),
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_user_key_activation_fk') THEN
    ALTER TABLE "enrollment_user_key" ADD CONSTRAINT "enrollment_user_key_activation_fk"
      FOREIGN KEY ("activation_id", "tenant_id") REFERENCES "enrollment_activation"("id", "tenant_id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_user_key_state_check') THEN
    ALTER TABLE "enrollment_user_key" ADD CONSTRAINT "enrollment_user_key_state_check" CHECK (
      "status" IN ('active', 'superseded', 'revoked', 'expired', 'relinquished')
      AND "binding" IN ('machine_attested', 'asserted')
      AND (
        "status_reason" IS NULL
        OR "status_reason" IN (
          'admin', 'machine_revoked', 'machine_unenrolled', 'user_suspended', 'user_deleted', 'idp_refused',
          'subject_mismatch', 'relinquished', 'dormant', 'superseded', 'cap_evicted', 'mak_replaced'
        )
      )
      AND ("status" = 'active') = ("closed_at" IS NULL)
      AND ("binding" <> 'machine_attested' OR "attested_at" IS NOT NULL)
    );
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION enrollment_user_key_owner_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.enrollment_user_key
    WHERE id = NEW.id AND status = 'active' AND user_id IS NULL
  ) THEN
    RAISE EXCEPTION 'an active user key must belong to a user'
      USING ERRCODE = '23514', CONSTRAINT = 'enrollment_user_key_owner_check';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'enrollment_user_key_owner_check' AND tgrelid = 'public.enrollment_user_key'::regclass
  ) THEN
    CREATE CONSTRAINT TRIGGER "enrollment_user_key_owner_check"
      AFTER INSERT OR UPDATE OF "user_id", "status" ON "enrollment_user_key"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION enrollment_user_key_owner_check();
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_user_key_thumbprint_idx" ON "enrollment_user_key" ("key_thumbprint");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_user_key_id_tenant_idx" ON "enrollment_user_key" ("id", "tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_user_key_active_tuple_idx"
  ON "enrollment_user_key" ("activation_id", "user_id", "os_account")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_user_key_active_activation_idx"
  ON "enrollment_user_key" ("activation_id")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_user_key_active_user_idx"
  ON "enrollment_user_key" ("tenant_id", "user_id")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_user_key_feed_idx"
  ON "enrollment_user_key" ("tenant_id", "closed_at", "id")
  WHERE "status" <> 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_user_key_dormancy_idx"
  ON "enrollment_user_key" ("tenant_id", "last_seen_at")
  WHERE "status" = 'active';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enrollment_user_key_block" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "activation_id" uuid NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "blocked_at" timestamp with time zone NOT NULL DEFAULT now(),
  "blocked_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "source_user_key_id" uuid REFERENCES "enrollment_user_key"("id") ON DELETE SET NULL,
  PRIMARY KEY ("activation_id", "user_id")
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'enrollment_user_key_block_activation_fk') THEN
    ALTER TABLE "enrollment_user_key_block" ADD CONSTRAINT "enrollment_user_key_block_activation_fk"
      FOREIGN KEY ("activation_id", "tenant_id") REFERENCES "enrollment_activation"("id", "tenant_id") ON DELETE CASCADE;
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enrollment_user_key_block_tenant_idx" ON "enrollment_user_key_block" ("tenant_id", "activation_id");
--> statement-breakpoint
ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "enrollment_user_key_id" uuid;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_registration_enrollment_user_key_id_fk') THEN
    ALTER TABLE "agent_registration" ADD CONSTRAINT "agent_registration_enrollment_user_key_id_fk"
      FOREIGN KEY ("enrollment_user_key_id", "tenant_id") REFERENCES "enrollment_user_key"("id", "tenant_id")
      ON DELETE SET NULL ("enrollment_user_key_id");
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_reg_enrollment_user_key_idx"
  ON "agent_registration" ("enrollment_user_key_id")
  WHERE "enrollment_user_key_id" IS NOT NULL;
--> statement-breakpoint
DO $mig$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['enrollment_user_key', 'enrollment_user_key_block'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_access', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id))',
      tbl || '_access', tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_deployment_guard', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (enrollment_deployment_check(tenant_id)) WITH CHECK (enrollment_deployment_check(tenant_id))',
      tbl || '_deployment_guard', tbl
    );
  END LOOP;
END
$mig$;
