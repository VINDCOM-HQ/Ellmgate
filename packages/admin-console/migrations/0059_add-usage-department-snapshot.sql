ALTER TABLE "token_usage_daily"
  ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "department"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "cost_centre" varchar(64),
  ADD COLUMN IF NOT EXISTS "membership_id" uuid REFERENCES "user_department_membership"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "token_usage_event"
  ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "department"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "cost_centre" varchar(64),
  ADD COLUMN IF NOT EXISTS "membership_id" uuid REFERENCES "user_department_membership"("id") ON DELETE SET NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.token_usage_daily_unique_idx')
      AND i.indisunique
      AND i.indnatts = 7
  ) THEN
    RETURN;
  END IF;

  DROP INDEX IF EXISTS "token_usage_daily_unique_idx";

  CREATE UNIQUE INDEX "token_usage_daily_unique_idx" ON "token_usage_daily" (
    "tenant_id",
    "user_id",
    "agent_id",
    "department_id",
    "date",
    "model",
    "provider"
  );
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_usage_daily_tenant_dept_date_idx" ON "token_usage_daily" ("tenant_id", "department_id", "date");
