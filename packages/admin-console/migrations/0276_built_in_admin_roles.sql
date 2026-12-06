CREATE TABLE IF NOT EXISTS "role_permission_migration_note" (
  "id" bigserial PRIMARY KEY,
  "migration" varchar(64) NOT NULL,
  "step" varchar(64) NOT NULL,
  "tenant_id" uuid NOT NULL,
  "role_id" uuid NOT NULL,
  "name_before" varchar(255),
  "name_after" varchar(255) NOT NULL,
  "system_before" boolean,
  "system_after" boolean NOT NULL,
  "permissions_before" jsonb,
  "permissions_after" jsonb NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = false AND "name" IN ('Global Administrator', 'Security Administrator', 'User Administrator', 'Device Administrator', 'AI Administrator', 'Usage & Billing Administrator', 'Knowledge Administrator', 'Global Reader', 'Audit Reader', 'User', 'Developer')
), "changed" AS (
  UPDATE "role"
  SET "name" = "role"."name" || ' (custom)'
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'renamed_custom', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = true AND "name" = 'Admin'
), "changed" AS (
  UPDATE "role"
  SET "name" = 'Global Administrator',
    "permissions" = ("role"."permissions" - ARRAY['console_access', 'manage_admin_roles', 'manage_role_assignments', 'manage_users', 'manage_roles', 'manage_policies', 'manage_security', 'manage_devices', 'manage_ai', 'manage_platform', 'manage_knowledge', 'view_configuration', 'manage_usage', 'manage_departments', 'view_all_usage', 'view_department_usage', 'export_chargeback', 'view_fleet', 'view_audit_trail', 'view_operational_logs', 'view_observability_dashboards', 'manage_observability_dashboards', 'view_observability_content', 'manage_models'] - 'admin') || '{"console_access":true,"manage_admin_roles":true,"manage_role_assignments":true,"manage_users":true,"manage_roles":true,"manage_policies":true,"manage_security":true,"manage_devices":true,"manage_ai":true,"manage_platform":true,"manage_knowledge":true,"view_configuration":true,"manage_usage":true,"manage_departments":true,"view_all_usage":true,"view_department_usage":true,"export_chargeback":true,"view_fleet":true,"view_audit_trail":true,"view_operational_logs":true,"view_observability_dashboards":true,"manage_observability_dashboards":true}'::jsonb
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'admin_to_global_administrator', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = false AND "applicability" <> 'tenant_default' AND "permissions" @> '{"admin": true}'::jsonb
), "changed" AS (
  UPDATE "role"
  SET "permissions" = ("role"."permissions" - 'admin') || '{"console_access":true,"manage_admin_roles":true,"manage_role_assignments":true,"manage_users":true,"manage_roles":true,"manage_policies":true,"manage_security":true,"manage_devices":true,"manage_ai":true,"manage_platform":true,"manage_knowledge":true,"view_configuration":true,"manage_usage":true,"manage_departments":true,"view_all_usage":true,"view_department_usage":true,"export_chargeback":true,"view_fleet":true,"view_audit_trail":true,"view_operational_logs":true,"view_observability_dashboards":true,"manage_observability_dashboards":true,"view_observability_content":true}'::jsonb
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'admin_expanded_with_content', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = false AND "applicability" = 'tenant_default' AND "permissions" @> '{"admin": true}'::jsonb
), "changed" AS (
  UPDATE "role"
  SET "permissions" = ("role"."permissions" - 'admin' - 'view_observability_content') || '{"console_access":true,"manage_admin_roles":true,"manage_role_assignments":true,"manage_users":true,"manage_roles":true,"manage_policies":true,"manage_security":true,"manage_devices":true,"manage_ai":true,"manage_platform":true,"manage_knowledge":true,"view_configuration":true,"manage_usage":true,"manage_departments":true,"view_all_usage":true,"view_department_usage":true,"export_chargeback":true,"view_fleet":true,"view_audit_trail":true,"view_operational_logs":true,"view_observability_dashboards":true,"manage_observability_dashboards":true}'::jsonb
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'admin_expanded', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "permissions" ? 'admin'
), "changed" AS (
  UPDATE "role"
  SET "permissions" = "role"."permissions" - 'admin'
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'admin_removed', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = true AND "name" = 'Viewer'
), "changed" AS (
  UPDATE "role"
  SET "name" = 'User'
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'viewer_renamed', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = true AND "name" NOT IN ('Global Administrator', 'Security Administrator', 'User Administrator', 'Device Administrator', 'AI Administrator', 'Usage & Billing Administrator', 'Knowledge Administrator', 'Global Reader', 'Audit Reader', 'User', 'Developer')
), "changed" AS (
  UPDATE "role"
  SET "is_system" = false
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'system_demoted', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "is_system" = true AND "name" IN ('User', 'Developer') AND "permissions" ?| ARRAY['console_access', 'manage_admin_roles', 'manage_role_assignments', 'manage_users', 'manage_roles', 'manage_policies', 'manage_security', 'manage_devices', 'manage_ai', 'manage_platform', 'manage_knowledge', 'view_configuration', 'manage_usage', 'manage_departments', 'view_all_usage', 'view_department_usage', 'export_chargeback', 'view_fleet', 'view_audit_trail', 'view_operational_logs', 'view_observability_dashboards', 'manage_observability_dashboards', 'view_observability_content', 'manage_models']
), "changed" AS (
  UPDATE "role"
  SET "permissions" = "role"."permissions" - ARRAY['console_access', 'manage_admin_roles', 'manage_role_assignments', 'manage_users', 'manage_roles', 'manage_policies', 'manage_security', 'manage_devices', 'manage_ai', 'manage_platform', 'manage_knowledge', 'view_configuration', 'manage_usage', 'manage_departments', 'view_all_usage', 'view_department_usage', 'export_chargeback', 'view_fleet', 'view_audit_trail', 'view_operational_logs', 'view_observability_dashboards', 'manage_observability_dashboards', 'view_observability_content', 'manage_models']
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'end_user_console_removed', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "prior" AS (
  SELECT "id", "name", "is_system", "permissions" FROM "role" WHERE "applicability" = 'tenant_default' AND "permissions" ? 'view_observability_content'
), "changed" AS (
  UPDATE "role"
  SET "permissions" = "role"."permissions" - 'view_observability_content'
  FROM "prior"
  WHERE "role"."id" = "prior"."id"
  RETURNING "role"."tenant_id", "role"."id", "prior"."name" AS "name_before", "role"."name" AS "name_after",
    "prior"."is_system" AS "system_before", "role"."is_system" AS "system_after",
    "prior"."permissions" AS "permissions_before", "role"."permissions" AS "permissions_after"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'tenant_default_content_removed', "tenant_id", "id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after"
FROM "changed";
--> statement-breakpoint
WITH "seeded" AS (
  INSERT INTO "role" ("tenant_id", "name", "permissions", "is_system", "applicability", "idp_group_ids", "entra_group_ids")
  SELECT "tenant"."id", "built_in"."name", "built_in"."permissions", true, "built_in"."applicability", '[]'::jsonb, '[]'::jsonb
  FROM "tenant"
  CROSS JOIN (
    VALUES
    ('Global Administrator', '{"console_access":true,"manage_admin_roles":true,"manage_role_assignments":true,"manage_users":true,"manage_roles":true,"manage_policies":true,"manage_security":true,"manage_devices":true,"manage_ai":true,"manage_platform":true,"manage_knowledge":true,"view_configuration":true,"manage_usage":true,"manage_departments":true,"view_all_usage":true,"view_department_usage":true,"export_chargeback":true,"view_fleet":true,"view_audit_trail":true,"view_operational_logs":true,"view_observability_dashboards":true,"manage_observability_dashboards":true}'::jsonb, 'explicit_groups'),
    ('Security Administrator', '{"console_access":true,"manage_security":true,"manage_policies":true,"view_audit_trail":true}'::jsonb, 'explicit_groups'),
    ('User Administrator', '{"console_access":true,"manage_users":true,"manage_role_assignments":true,"manage_departments":true,"manage_roles":true}'::jsonb, 'explicit_groups'),
    ('Device Administrator', '{"console_access":true,"manage_devices":true,"view_fleet":true}'::jsonb, 'explicit_groups'),
    ('AI Administrator', '{"console_access":true,"manage_ai":true}'::jsonb, 'explicit_groups'),
    ('Usage & Billing Administrator', '{"console_access":true,"manage_usage":true,"manage_departments":true,"view_all_usage":true,"view_department_usage":true,"export_chargeback":true}'::jsonb, 'explicit_groups'),
    ('Knowledge Administrator', '{"console_access":true,"manage_knowledge":true}'::jsonb, 'explicit_groups'),
    ('Global Reader', '{"console_access":true,"view_configuration":true,"view_all_usage":true,"view_department_usage":true,"view_fleet":true,"view_audit_trail":true,"view_operational_logs":true,"view_observability_dashboards":true}'::jsonb, 'explicit_groups'),
    ('Audit Reader', '{"console_access":true,"view_audit_trail":true,"view_operational_logs":true}'::jsonb, 'explicit_groups'),
    ('User', '{}'::jsonb, 'tenant_default'),
    ('Developer', '{"use_agent":true,"use_tools":true}'::jsonb, 'tenant_default')
  ) AS "built_in" ("name", "permissions", "applicability")
  ON CONFLICT ("tenant_id", "name") DO NOTHING
  RETURNING "tenant_id", "id", "name", "is_system", "permissions"
)
INSERT INTO "role_permission_migration_note" ("migration", "step", "tenant_id", "role_id", "name_before", "name_after", "system_before", "system_after", "permissions_before", "permissions_after")
SELECT '0276_built_in_admin_roles', 'seeded', "tenant_id", "id", NULL, "name", NULL, "is_system", NULL, "permissions"
FROM "seeded";
--> statement-breakpoint
DO $report$
DECLARE
  "entry" record;
BEGIN
  FOR "entry" IN
    SELECT "step", count(*) AS "roles"
    FROM "role_permission_migration_note"
    WHERE "migration" = '0276_built_in_admin_roles'
    GROUP BY "step"
    ORDER BY "step"
  LOOP
    RAISE NOTICE '0276_built_in_admin_roles: % role(s) changed by step %', "entry"."roles", "entry"."step";
  END LOOP;
END $report$;
