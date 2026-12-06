CREATE TABLE IF NOT EXISTS "agents_md_template" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "description" varchar(512) NOT NULL DEFAULT '',
  "content" text NOT NULL,
  "content_sha256" char(64) NOT NULL,
  "is_default" boolean NOT NULL DEFAULT false,
  "created_by" varchar(512),
  "updated_by" varchar(512),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_template_tenant_name_uniq') THEN
    ALTER TABLE "agents_md_template" ADD CONSTRAINT "agents_md_template_tenant_name_uniq" UNIQUE ("tenant_id", "name");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_template_tenant_id_uniq') THEN
    ALTER TABLE "agents_md_template" ADD CONSTRAINT "agents_md_template_tenant_id_uniq" UNIQUE ("tenant_id", "id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_template_values_check') THEN
    ALTER TABLE "agents_md_template" ADD CONSTRAINT "agents_md_template_values_check"
      CHECK (
        octet_length("content") BETWEEN 1 AND 65536
        AND char_length("name") BETWEEN 1 AND 128
        AND "content_sha256" ~ '^[0-9a-f]{64}$'
      );
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "agents_md_template_one_default_idx"
  ON "agents_md_template" ("tenant_id") WHERE "is_default";
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "agents_md_user_assignment" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "template_id" uuid NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_user_assignment_template_fk') THEN
    ALTER TABLE "agents_md_user_assignment" ADD CONSTRAINT "agents_md_user_assignment_template_fk"
      FOREIGN KEY ("tenant_id", "template_id") REFERENCES "agents_md_template"("tenant_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_user_assignment_tenant_user_uniq') THEN
    ALTER TABLE "agents_md_user_assignment" ADD CONSTRAINT "agents_md_user_assignment_tenant_user_uniq"
      UNIQUE ("tenant_id", "user_id");
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "agents_md_user_assignment_template_idx"
  ON "agents_md_user_assignment" ("tenant_id", "template_id");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "agents_md_role_assignment" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "template_id" uuid NOT NULL,
  "role_id" uuid NOT NULL REFERENCES "role"("id") ON DELETE CASCADE,
  "priority" integer NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_role_assignment_template_fk') THEN
    ALTER TABLE "agents_md_role_assignment" ADD CONSTRAINT "agents_md_role_assignment_template_fk"
      FOREIGN KEY ("tenant_id", "template_id") REFERENCES "agents_md_template"("tenant_id", "id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_role_assignment_tenant_role_uniq') THEN
    ALTER TABLE "agents_md_role_assignment" ADD CONSTRAINT "agents_md_role_assignment_tenant_role_uniq"
      UNIQUE ("tenant_id", "role_id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_role_assignment_tenant_priority_uniq') THEN
    ALTER TABLE "agents_md_role_assignment" ADD CONSTRAINT "agents_md_role_assignment_tenant_priority_uniq"
      UNIQUE ("tenant_id", "priority") DEFERRABLE INITIALLY DEFERRED;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_md_role_assignment_priority_check') THEN
    ALTER TABLE "agents_md_role_assignment" ADD CONSTRAINT "agents_md_role_assignment_priority_check"
      CHECK ("priority" >= 0);
  END IF;
END
$mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "agents_md_role_assignment_template_idx"
  ON "agents_md_role_assignment" ("tenant_id", "template_id");
--> statement-breakpoint

ALTER TABLE "agents_md_template" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents_md_template" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents_md_user_assignment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents_md_user_assignment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents_md_role_assignment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents_md_role_assignment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'agents_md_template' AND policyname = 'agents_md_template_tenant_isolation'
  ) THEN
    CREATE POLICY "agents_md_template_tenant_isolation" ON "agents_md_template"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'agents_md_user_assignment' AND policyname = 'agents_md_user_assignment_tenant_isolation'
  ) THEN
    CREATE POLICY "agents_md_user_assignment_tenant_isolation" ON "agents_md_user_assignment"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'agents_md_role_assignment' AND policyname = 'agents_md_role_assignment_tenant_isolation'
  ) THEN
    CREATE POLICY "agents_md_role_assignment_tenant_isolation" ON "agents_md_role_assignment"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.agents_md_template'::regclass
      AND tgname = 'agents_md_template_bump_tenant_policy_revision'
  ) THEN
    CREATE TRIGGER "agents_md_template_bump_tenant_policy_revision"
    AFTER INSERT OR UPDATE OR DELETE ON "agents_md_template"
    FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.agents_md_user_assignment'::regclass
      AND tgname = 'agents_md_user_assignment_bump_tenant_policy_revision'
  ) THEN
    CREATE TRIGGER "agents_md_user_assignment_bump_tenant_policy_revision"
    AFTER INSERT OR UPDATE OR DELETE ON "agents_md_user_assignment"
    FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.agents_md_role_assignment'::regclass
      AND tgname = 'agents_md_role_assignment_bump_tenant_policy_revision'
  ) THEN
    CREATE TRIGGER "agents_md_role_assignment_bump_tenant_policy_revision"
    AFTER INSERT OR UPDATE OR DELETE ON "agents_md_role_assignment"
    FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"();
  END IF;
END
$mig$;
