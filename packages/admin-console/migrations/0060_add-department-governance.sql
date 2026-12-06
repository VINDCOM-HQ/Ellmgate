ALTER TABLE "token_limit"
  ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "department"("id") ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS "token_limit_department_idx" ON "token_limit" ("tenant_id", "department_id");

CREATE TABLE IF NOT EXISTS "department_idp_rule" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "department_id" uuid NOT NULL REFERENCES "department"("id") ON DELETE CASCADE,
  "idp_group_id" varchar(255) NOT NULL,
  "priority" integer NOT NULL DEFAULT 0,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "department_idp_rule_tenant_group_idx" ON "department_idp_rule" ("tenant_id", "idp_group_id");
CREATE INDEX IF NOT EXISTS "department_idp_rule_tenant_dept_idx" ON "department_idp_rule" ("tenant_id", "department_id");

CREATE TABLE IF NOT EXISTS "usage_adjustment" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "department_id" uuid REFERENCES "department"("id") ON DELETE SET NULL,
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "cost_micro_cents_delta" bigint NOT NULL DEFAULT 0,
  "token_delta" bigint NOT NULL DEFAULT 0,
  "reason" varchar(500) NOT NULL,
  "created_by_user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "usage_adjustment_tenant_period_idx" ON "usage_adjustment" ("tenant_id", "period_start", "period_end");
CREATE INDEX IF NOT EXISTS "usage_adjustment_tenant_dept_idx" ON "usage_adjustment" ("tenant_id", "department_id");
