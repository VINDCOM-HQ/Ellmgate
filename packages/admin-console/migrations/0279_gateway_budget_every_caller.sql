ALTER TABLE "gateway_budget_policy" ADD COLUMN IF NOT EXISTS "user_id" uuid REFERENCES "user"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD COLUMN IF NOT EXISTS "role_id" uuid REFERENCES "role"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "department"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP CONSTRAINT IF EXISTS "gateway_budget_policy_scope_check";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD CONSTRAINT "gateway_budget_policy_scope_check" CHECK (
  "scope_type" IN ('tenant', 'integration_key', 'user', 'role', 'department')
);
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP CONSTRAINT IF EXISTS "gateway_budget_policy_scope_key_check";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD CONSTRAINT "gateway_budget_policy_scope_key_check" CHECK (
  (
    "scope_type" = 'tenant'
    AND "integration_access_key_id" IS NULL
    AND "user_id" IS NULL
    AND "role_id" IS NULL
    AND "department_id" IS NULL
  )
  OR (
    "scope_type" = 'integration_key'
    AND "integration_access_key_id" IS NOT NULL
    AND "user_id" IS NULL
    AND "role_id" IS NULL
    AND "department_id" IS NULL
  )
  OR (
    "scope_type" = 'user'
    AND "user_id" IS NOT NULL
    AND "integration_access_key_id" IS NULL
    AND "role_id" IS NULL
    AND "department_id" IS NULL
  )
  OR (
    "scope_type" = 'role'
    AND "role_id" IS NOT NULL
    AND "integration_access_key_id" IS NULL
    AND "user_id" IS NULL
    AND "department_id" IS NULL
  )
  OR (
    "scope_type" = 'department'
    AND "department_id" IS NOT NULL
    AND "integration_access_key_id" IS NULL
    AND "user_id" IS NULL
    AND "role_id" IS NULL
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_budget_policy_tenant_subject_idx"
  ON "gateway_budget_policy" ("tenant_id", "scope_type", "user_id", "role_id", "department_id");
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ALTER COLUMN "integration_access_key_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ADD COLUMN IF NOT EXISTS "user_id" uuid REFERENCES "user"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ADD COLUMN IF NOT EXISTS "role_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ADD COLUMN IF NOT EXISTS "department_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
--> statement-breakpoint
UPDATE "gateway_budget_reservation" AS "reservation"
SET "user_id" = "key"."acting_user_id"
FROM "integration_access_key" AS "key"
WHERE "reservation"."integration_access_key_id" = "key"."id"
  AND "reservation"."tenant_id" = "key"."tenant_id"
  AND "reservation"."user_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" DROP CONSTRAINT IF EXISTS "gateway_budget_reservation_subject_check";
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ADD CONSTRAINT "gateway_budget_reservation_subject_check" CHECK (
  "integration_access_key_id" IS NOT NULL OR "user_id" IS NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_reservation_caller_idempotency_uniq"
  ON "gateway_budget_reservation" ("tenant_id", "user_id", "idempotency_key")
  WHERE "integration_access_key_id" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_budget_reservation_user_time_idx"
  ON "gateway_budget_reservation" ("tenant_id", "user_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gateway_budget_warning" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "policy_id" uuid NOT NULL REFERENCES "gateway_budget_policy"("id") ON DELETE CASCADE,
  "period_start" timestamptz NOT NULL,
  "limit_kind" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "gateway_budget_warning_limit_kind_check" CHECK ("limit_kind" IN ('requests', 'tokens', 'cost'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_warning_policy_period_uniq"
  ON "gateway_budget_warning" ("policy_id", "period_start");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_budget_warning_tenant_time_idx"
  ON "gateway_budget_warning" ("tenant_id", "created_at");
--> statement-breakpoint
ALTER TABLE "gateway_budget_warning" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gateway_budget_warning" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid = 'public.gateway_budget_warning'::regclass
      AND polname = 'gateway_budget_warning_tenant_isolation'
  ) THEN
    CREATE POLICY "gateway_budget_warning_tenant_isolation" ON "gateway_budget_warning"
    FOR ALL USING ("ellmgate_tenant_rls_check"("tenant_id"))
    WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END $$;
