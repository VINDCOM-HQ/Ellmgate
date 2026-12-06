UPDATE "role"
SET "applicability" = 'explicit_groups'
WHERE "is_system" = true
  AND "name" = 'Ops Viewer'
  AND "applicability" = 'tenant_default';
