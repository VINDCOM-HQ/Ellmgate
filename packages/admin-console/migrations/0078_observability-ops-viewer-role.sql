INSERT INTO "role" ("tenant_id", "name", "entra_group_ids", "permissions", "is_system")
SELECT t."id", 'Ops Viewer', '[]'::jsonb, '{"view_operational_logs": true, "view_observability_dashboards": true}'::jsonb, true
FROM "tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "role" r
  WHERE r."tenant_id" = t."id" AND r."name" = 'Ops Viewer' AND r."is_system" = true
);
