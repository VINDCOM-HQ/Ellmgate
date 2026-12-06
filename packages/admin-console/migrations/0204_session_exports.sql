CREATE TABLE IF NOT EXISTS "session_export" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "owner_user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "origin" varchar(16) NOT NULL DEFAULT 'engine',
  "purpose" varchar(16) NOT NULL DEFAULT 'colleague',
  "title_enc" text NOT NULL,
  "tag" varchar(64),
  "format_version" integer NOT NULL DEFAULT 2,
  "content_enc" text,
  "content_sha256" varchar(64),
  "bundle_bytes" integer NOT NULL DEFAULT 0,
  "message_count" integer NOT NULL DEFAULT 0,
  "part_count" integer NOT NULL DEFAULT 0,
  "tool_call_count" integer NOT NULL DEFAULT 0,
  "diff_count" integer NOT NULL DEFAULT 0,
  "producer_surface" varchar(16),
  "producer_version" varchar(64),
  "redaction_counts" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "injection_suspected" boolean NOT NULL DEFAULT false,
  "injection_types" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "idempotency_key" varchar(128),
  "request_sha256" varchar(64),
  "legal_hold" boolean NOT NULL DEFAULT false,
  "legal_hold_set_at" timestamptz,
  "legal_hold_set_by" uuid,
  "expires_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "revoked_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_export_values_check') THEN
    ALTER TABLE "session_export" ADD CONSTRAINT "session_export_values_check"
      CHECK (
        "origin" IN ('engine', 'gateway')
        AND "purpose" IN ('colleague', 'support', 'archive')
        AND ("tag" IS NULL OR "tag" ~ '^[a-z0-9][a-z0-9-]{0,63}$')
        AND ("content_sha256" IS NULL OR "content_sha256" ~ '^[0-9a-f]{64}$')
        AND ("producer_surface" IS NULL OR "producer_surface" IN ('tui', 'desktop', 'vscode', 'webui'))
        AND "bundle_bytes" >= 0 AND "message_count" >= 0 AND "part_count" >= 0
        AND "tool_call_count" >= 0 AND "diff_count" >= 0
        AND jsonb_typeof("redaction_counts") = 'object'
        AND jsonb_typeof("injection_types") = 'array'
        AND ("origin" = 'engine' OR "content_enc" IS NULL)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_export_expiry_check') THEN
    ALTER TABLE "session_export" ADD CONSTRAINT "session_export_expiry_check" CHECK ("expires_at" > "created_at");
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_export_tenant_owner_idx" ON "session_export" ("tenant_id", "owner_user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_export_tenant_expiry_idx" ON "session_export" ("tenant_id", "expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_export_purge_idx" ON "session_export" ("legal_hold", "expires_at", "revoked_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "session_export_idempotency_idx" ON "session_export" ("tenant_id", "owner_user_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_export_grant" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "export_id" uuid NOT NULL REFERENCES "session_export"("id") ON DELETE CASCADE,
  "subject_type" varchar(16) NOT NULL,
  "subject_id" uuid NOT NULL,
  "include_sub_departments" boolean NOT NULL DEFAULT false,
  "access" varchar(16) NOT NULL DEFAULT 'view',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "session_export_grant_subject_uniq" UNIQUE ("export_id", "subject_type", "subject_id")
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_export_grant_values_check') THEN
    ALTER TABLE "session_export_grant" ADD CONSTRAINT "session_export_grant_values_check"
      CHECK (
        "subject_type" IN ('user', 'role', 'department')
        AND "access" IN ('view', 'view_import')
        AND ("subject_type" = 'department' OR "include_sub_departments" = false)
      );
  END IF;
END
$mig$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_export_grant_subject_idx" ON "session_export_grant" ("tenant_id", "subject_type", "subject_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_export_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "allow_import" boolean NOT NULL DEFAULT true,
  "max_bundle_bytes" integer NOT NULL DEFAULT 10485760,
  "default_ttl_days" integer NOT NULL DEFAULT 30,
  "max_ttl_days" integer NOT NULL DEFAULT 90,
  "allowed_purposes" jsonb NOT NULL DEFAULT '["colleague","support"]'::jsonb,
  "audience_users" boolean NOT NULL DEFAULT true,
  "audience_roles" boolean NOT NULL DEFAULT true,
  "audience_departments" boolean NOT NULL DEFAULT true,
  "audience_include_sub_departments" boolean NOT NULL DEFAULT true,
  "support_role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "include_reasoning" boolean NOT NULL DEFAULT false,
  "tool_output" varchar(16) NOT NULL DEFAULT 'truncated',
  "secret_handling" varchar(16) NOT NULL DEFAULT 'redact',
  "owner_can_delete" boolean NOT NULL DEFAULT true,
  "admin_content_access" varchar(32) NOT NULL DEFAULT 'full',
  "updated_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "session_export_policy_tenant_uniq" UNIQUE ("tenant_id")
);
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_export_policy_values_check') THEN
    ALTER TABLE "session_export_policy" ADD CONSTRAINT "session_export_policy_values_check"
      CHECK (
        "max_bundle_bytes" BETWEEN 65536 AND 26214400
        AND "default_ttl_days" BETWEEN 1 AND 3650
        AND "max_ttl_days" BETWEEN 1 AND 3650
        AND "default_ttl_days" <= "max_ttl_days"
        AND "tool_output" IN ('truncated', 'none')
        AND "secret_handling" IN ('redact', 'block')
        AND "admin_content_access" IN ('full', 'support_and_hold_only')
        AND jsonb_typeof("allowed_purposes") = 'array'
        AND jsonb_array_length("allowed_purposes") BETWEEN 1 AND 3
        AND jsonb_typeof("support_role_ids") = 'array'
        AND jsonb_array_length("support_role_ids") <= 50
      );
  END IF;
END
$mig$;
--> statement-breakpoint
ALTER TABLE "session_export" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "session_export" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "session_export_grant" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "session_export_grant" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "session_export_policy" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "session_export_policy" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'session_export' AND policyname = 'session_export_tenant_isolation') THEN
    CREATE POLICY "session_export_tenant_isolation" ON "session_export"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'session_export_grant' AND policyname = 'session_export_grant_tenant_isolation') THEN
    CREATE POLICY "session_export_grant_tenant_isolation" ON "session_export_grant"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'session_export_policy' AND policyname = 'session_export_policy_tenant_isolation') THEN
    CREATE POLICY "session_export_policy_tenant_isolation" ON "session_export_policy"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint
DO $mig$
DECLARE
  pending record;
BEGIN
  IF to_regclass('public.shared_session') IS NULL THEN
    RETURN;
  END IF;
  FOR pending IN
    SELECT "tenant_id", count(*)::int AS invalidated
    FROM "shared_session"
    WHERE "bundle" IS NOT NULL OR "bundle_enc" IS NOT NULL OR "revoked_at" IS NULL
    GROUP BY "tenant_id"
  LOOP
    IF to_regclass('public.audit_trail') IS NOT NULL THEN
      INSERT INTO "audit_trail" ("tenant_id", "actor_id", "actor_email", "action", "resource", "details", "ip_address")
      VALUES (
        pending."tenant_id",
        '00000000-0000-0000-0000-000000000000',
        'migration',
        'session_export.legacy_invalidated',
        'session_export',
        jsonb_build_object('migration', '0204_session_exports', 'table', 'shared_session', 'invalidated', pending.invalidated),
        'system'
      );
    END IF;
    UPDATE "shared_session"
    SET "bundle" = NULL, "bundle_enc" = NULL, "revoked_at" = COALESCE("revoked_at", now())
    WHERE "tenant_id" = pending."tenant_id"
      AND ("bundle" IS NOT NULL OR "bundle_enc" IS NOT NULL OR "revoked_at" IS NULL);
  END LOOP;
END
$mig$;
