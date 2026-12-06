CREATE TABLE IF NOT EXISTS "department" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(255) NOT NULL,
  "code" varchar(64) NOT NULL,
  "cost_centre" varchar(64) NOT NULL,
  "gl_account" varchar(64),
  "parent_department_id" uuid REFERENCES "department"("id") ON DELETE SET NULL,
  "path" text NOT NULL,
  "budget_owner_user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "external_source" varchar(64),
  "external_id" varchar(255),
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "department_tenant_code_idx" ON "department" ("tenant_id", "code");
CREATE INDEX IF NOT EXISTS "department_tenant_parent_idx" ON "department" ("tenant_id", "parent_department_id");
CREATE INDEX IF NOT EXISTS "department_tenant_path_idx" ON "department" ("tenant_id", "path");

CREATE TABLE IF NOT EXISTS "user_department_membership" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "department_id" uuid NOT NULL REFERENCES "department"("id") ON DELETE CASCADE,
  "is_primary" boolean NOT NULL DEFAULT true,
  "effective_from" timestamptz NOT NULL,
  "effective_to" timestamptz,
  "source" varchar(32) NOT NULL DEFAULT 'manual',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "user_dept_membership_tenant_user_idx" ON "user_department_membership" ("tenant_id", "user_id", "effective_from");
CREATE INDEX IF NOT EXISTS "user_dept_membership_tenant_dept_idx" ON "user_department_membership" ("tenant_id", "department_id");
CREATE INDEX IF NOT EXISTS "user_dept_membership_primary_idx" ON "user_department_membership" ("tenant_id", "user_id", "is_primary");
