DROP TABLE IF EXISTS "gateway_budget_warning";
--> statement-breakpoint
DROP INDEX IF EXISTS "gateway_budget_reservation_user_time_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "gateway_budget_reservation_caller_idempotency_uniq";
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" DROP CONSTRAINT IF EXISTS "gateway_budget_reservation_subject_check";
--> statement-breakpoint
DELETE FROM "gateway_budget_reservation" WHERE "integration_access_key_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" ALTER COLUMN "integration_access_key_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" DROP COLUMN IF EXISTS "department_ids";
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" DROP COLUMN IF EXISTS "role_ids";
--> statement-breakpoint
ALTER TABLE "gateway_budget_reservation" DROP COLUMN IF EXISTS "user_id";
--> statement-breakpoint
DROP INDEX IF EXISTS "gateway_budget_policy_tenant_subject_idx";
--> statement-breakpoint
DELETE FROM "gateway_budget_policy" WHERE "scope_type" IN ('user', 'role', 'department');
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP CONSTRAINT IF EXISTS "gateway_budget_policy_scope_key_check";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD CONSTRAINT "gateway_budget_policy_scope_key_check" CHECK (
  ("scope_type" = 'tenant' AND "integration_access_key_id" IS NULL)
  OR ("scope_type" = 'integration_key' AND "integration_access_key_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP CONSTRAINT IF EXISTS "gateway_budget_policy_scope_check";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" ADD CONSTRAINT "gateway_budget_policy_scope_check" CHECK (
  "scope_type" IN ('tenant', 'integration_key')
);
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP COLUMN IF EXISTS "department_id";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP COLUMN IF EXISTS "role_id";
--> statement-breakpoint
ALTER TABLE "gateway_budget_policy" DROP COLUMN IF EXISTS "user_id";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0279_gateway_budget_every_caller';
