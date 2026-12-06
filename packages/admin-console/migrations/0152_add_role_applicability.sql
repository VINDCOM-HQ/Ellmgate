ALTER TABLE "role"
  ADD COLUMN IF NOT EXISTS "applicability" varchar(32) NOT NULL DEFAULT 'explicit_groups';

ALTER TABLE "role"
  DROP CONSTRAINT IF EXISTS "role_applicability_check";

ALTER TABLE "role"
  ADD CONSTRAINT "role_applicability_check"
  CHECK ("applicability" IN ('explicit_groups', 'tenant_default'));

UPDATE "role"
SET "applicability" = 'tenant_default'
WHERE "is_system" = true
  AND "applicability" = 'explicit_groups'
  AND "name" <> 'Ops Viewer'
  AND jsonb_array_length(COALESCE("idp_group_ids", '[]'::jsonb)) = 0
  AND jsonb_array_length(COALESCE("entra_group_ids", '[]'::jsonb)) = 0
  AND COALESCE(("permissions" ->> 'admin')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_roles')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_policies')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_models')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_departments')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_branding')::boolean, false) = false
  AND COALESCE(("permissions" ->> 'manage_observability_dashboards')::boolean, false) = false;

CREATE INDEX IF NOT EXISTS "role_tenant_applicability_idx" ON "role" ("tenant_id", "applicability");
