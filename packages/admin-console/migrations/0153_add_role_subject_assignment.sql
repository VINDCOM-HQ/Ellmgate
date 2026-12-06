CREATE TABLE IF NOT EXISTS "role_subject_assignment" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "role_id" uuid NOT NULL REFERENCES "role"("id") ON DELETE CASCADE,
  "subject_id" varchar(512) NOT NULL,
  "status" varchar(32) NOT NULL DEFAULT 'active',
  "source" varchar(64) NOT NULL,
  "assigned_by" varchar(512) NOT NULL,
  "reason" varchar(1000) NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE "role_subject_assignment"
  DROP CONSTRAINT IF EXISTS "role_subject_assignment_status_check";

ALTER TABLE "role_subject_assignment"
  ADD CONSTRAINT "role_subject_assignment_status_check"
  CHECK ("status" IN ('active', 'revoked', 'suspended'));

CREATE INDEX IF NOT EXISTS "role_subject_assignment_tenant_idx"
  ON "role_subject_assignment" ("tenant_id");

CREATE INDEX IF NOT EXISTS "role_subject_assignment_tenant_subject_idx"
  ON "role_subject_assignment" ("tenant_id", "subject_id");

CREATE UNIQUE INDEX IF NOT EXISTS "role_subject_assignment_role_subject_idx"
  ON "role_subject_assignment" ("role_id", "subject_id");

ALTER TABLE "role"
  DROP CONSTRAINT IF EXISTS "role_applicability_check";

ALTER TABLE "role"
  ADD CONSTRAINT "role_applicability_check"
  CHECK ("applicability" IN ('explicit_groups', 'explicit_subjects', 'tenant_default'));
