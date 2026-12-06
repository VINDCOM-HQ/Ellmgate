DROP INDEX IF EXISTS "gateway_request_log_retention_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "token_usage_event_tenant_idempotency_idx";
--> statement-breakpoint
ALTER TABLE IF EXISTS "token_usage_event" DROP COLUMN IF EXISTS "idempotency_key";
--> statement-breakpoint
ALTER TABLE IF EXISTS "user" DROP CONSTRAINT IF EXISTS "user_suspended_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE IF EXISTS "user" DROP COLUMN IF EXISTS "suspended_by";
--> statement-breakpoint
ALTER TABLE IF EXISTS "user" DROP COLUMN IF EXISTS "suspended_at";
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.agent_reg_tenant_user_host_idx')
      AND i.indisunique
  ) THEN
    DELETE FROM "agent_registration" a
    USING "agent_registration" b
    WHERE a."tenant_id" = b."tenant_id"
      AND a."user_id" = b."user_id"
      AND a."hostname" = b."hostname"
      AND (a."updated_at", a."id") < (b."updated_at", b."id");
    DROP INDEX IF EXISTS "agent_reg_tenant_user_host_idx";
    CREATE UNIQUE INDEX "agent_reg_tenant_user_host_idx" ON "agent_registration" ("tenant_id", "user_id", "hostname");
  END IF;
  DROP INDEX IF EXISTS "agent_reg_device_id_idx";
  ALTER TABLE "agent_registration" DROP COLUMN IF EXISTS "device_secret_hash";
  ALTER TABLE "agent_registration" DROP COLUMN IF EXISTS "device_id";
END $$;
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0202_device_credential_user_suspension';
