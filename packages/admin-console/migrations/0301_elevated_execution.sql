CREATE TABLE IF NOT EXISTS "elevated_execution_entry" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mode" varchar(16) NOT NULL DEFAULT 'refuse',
  "people" jsonb NOT NULL,
  "devices" jsonb NOT NULL,
  "require_hardware_key" boolean NOT NULL DEFAULT false,
  "expires_at" timestamptz,
  "note" varchar(500) NOT NULL DEFAULT '',
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "updated_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "elevated_execution_entry_tenant_idx" ON "elevated_execution_entry" ("tenant_id");
--> statement-breakpoint

ALTER TABLE "elevated_execution_entry" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "elevated_execution_entry" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'elevated_execution_entry' AND policyname = 'elevated_execution_entry_tenant_isolation'
  ) THEN
    CREATE POLICY "elevated_execution_entry_tenant_isolation" ON "elevated_execution_entry"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'elevated_execution_entry_mode_check') THEN
    ALTER TABLE "elevated_execution_entry" ADD CONSTRAINT "elevated_execution_entry_mode_check"
      CHECK ("mode" IN ('refuse', 'approve', 'allow'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'elevated_execution_entry_people_check') THEN
    ALTER TABLE "elevated_execution_entry" ADD CONSTRAINT "elevated_execution_entry_people_check"
      CHECK (jsonb_typeof("people") = 'object' AND ("people" ->> 'kind') IN ('anyone', 'selected'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'elevated_execution_entry_devices_check') THEN
    ALTER TABLE "elevated_execution_entry" ADD CONSTRAINT "elevated_execution_entry_devices_check"
      CHECK (jsonb_typeof("devices") = 'object' AND ("devices" ->> 'kind') IN ('any', 'selected'));
  END IF;
END
$mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "execution_elevated" boolean;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "execution_kinds" jsonb;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "execution_reported_at" timestamptz;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_execution_kinds_shape'
      AND conrelid = 'public.agent_registration'::regclass
  ) THEN
    ALTER TABLE "agent_registration"
      ADD CONSTRAINT "agent_registration_execution_kinds_shape"
      CHECK ("execution_kinds" IS NULL OR jsonb_typeof("execution_kinds") = 'array');
  END IF;
END
$mig$;
