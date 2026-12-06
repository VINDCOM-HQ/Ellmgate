DO $$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "device_id" varchar(64);
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "device_secret_hash" text;
  CREATE UNIQUE INDEX IF NOT EXISTS "agent_reg_device_id_idx" ON "agent_registration" ("device_id") WHERE "device_id" IS NOT NULL;
  IF EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.agent_reg_tenant_user_host_idx')
      AND i.indisunique
  ) THEN
    DROP INDEX "agent_reg_tenant_user_host_idx";
  END IF;
  CREATE INDEX IF NOT EXISTS "agent_reg_tenant_user_host_idx" ON "agent_registration" ("tenant_id", "user_id", "hostname");
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public."user"') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp with time zone;
  ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "suspended_by" uuid;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_suspended_by_user_id_fk'
      AND conrelid = 'public."user"'::regclass
  ) THEN
    ALTER TABLE "user"
      ADD CONSTRAINT "user_suspended_by_user_id_fk"
      FOREIGN KEY ("suspended_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.token_usage_event') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "token_usage_event" ADD COLUMN IF NOT EXISTS "idempotency_key" varchar(255);
  CREATE INDEX IF NOT EXISTS "token_usage_event_tenant_idempotency_idx" ON "token_usage_event" ("tenant_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.gateway_request_log') IS NULL THEN
    RETURN;
  END IF;
  CREATE INDEX IF NOT EXISTS "gateway_request_log_retention_idx" ON "gateway_request_log" ("retention_expires_at");
END $$;
