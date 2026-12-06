UPDATE "role"
SET "permissions" = "permissions" || '{"view_operational_logs": true, "view_observability_dashboards": true, "manage_observability_dashboards": true}'::jsonb
WHERE "name" = 'Admin' AND "is_system" = true;
