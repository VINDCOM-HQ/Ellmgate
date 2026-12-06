DO $$
BEGIN
  IF to_regclass('public.agent_registration') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
  ALTER TABLE "agent_registration" ADD COLUMN IF NOT EXISTS "revoked_by" uuid;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_revoked_by_user_id_fk'
      AND conrelid = 'public.agent_registration'::regclass
  ) THEN
    ALTER TABLE "agent_registration"
      ADD CONSTRAINT "agent_registration_revoked_by_user_id_fk"
      FOREIGN KEY ("revoked_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_reg_revoked_idx" ON "agent_registration" ("tenant_id") WHERE "revoked_at" IS NOT NULL;
