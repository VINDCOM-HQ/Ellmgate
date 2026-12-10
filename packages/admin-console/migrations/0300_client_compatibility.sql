DO $$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "config_status" varchar(64);
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "config_contract" integer;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_config_status_shape'
      AND conrelid = 'public.agent_registration'::regclass
  ) THEN
    ALTER TABLE "agent_registration"
      ADD CONSTRAINT "agent_registration_config_status_shape"
      CHECK ("config_status" IS NULL OR "config_status" ~ '^[a-z_]{1,64}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_config_contract_range'
      AND conrelid = 'public.agent_registration'::regclass
  ) THEN
    ALTER TABLE "agent_registration"
      ADD CONSTRAINT "agent_registration_config_contract_range"
      CHECK ("config_contract" IS NULL OR "config_contract" BETWEEN 0 AND 10000);
  END IF;
END $$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "client_compatibility_signal" (
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "source" varchar(32) NOT NULL,
  "device_key" varchar(128) NOT NULL,
  "user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "agent_type" varchar(64),
  "client_version" varchar(64),
  "reason" varchar(64) NOT NULL,
  "seen_count" integer NOT NULL DEFAULT 1,
  "first_seen_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "client_compatibility_signal_pkey" PRIMARY KEY ("tenant_id", "source", "device_key"),
  CONSTRAINT "client_compatibility_signal_source_known" CHECK ("source" IN ('audit_batch', 'config_request')),
  CONSTRAINT "client_compatibility_signal_device_key_shape" CHECK ("device_key" ~ '^[!-~]{1,128}$'),
  CONSTRAINT "client_compatibility_signal_reason_shape" CHECK ("reason" ~ '^[a-z_]{1,64}$'),
  CONSTRAINT "client_compatibility_signal_agent_type_shape" CHECK ("agent_type" IS NULL OR "agent_type" ~ '^[a-z]{1,64}$'),
  CONSTRAINT "client_compatibility_signal_version_shape" CHECK ("client_version" IS NULL OR "client_version" ~ '^[0-9A-Za-z.+-]{1,64}$'),
  CONSTRAINT "client_compatibility_signal_seen_count_positive" CHECK ("seen_count" >= 1)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "client_compatibility_signal_seen_idx" ON "client_compatibility_signal" ("tenant_id", "last_seen_at");
--> statement-breakpoint

ALTER TABLE "client_compatibility_signal" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "client_compatibility_signal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'client_compatibility_signal' AND policyname = 'client_compatibility_signal_tenant_isolation'
  ) THEN
    CREATE POLICY "client_compatibility_signal_tenant_isolation" ON "client_compatibility_signal"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
