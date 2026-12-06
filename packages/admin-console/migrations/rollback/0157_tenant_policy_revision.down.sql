DO $rollback$
DECLARE
  target_table text;
  policy_bearing_tables CONSTANT text[] := ARRAY[
    'policy',
    'role',
    'role_subject_assignment',
    'tool_permission',
    'mcp_server',
    'gateway_mcp_tool_allowlist'
  ];
BEGIN
  FOREACH target_table IN ARRAY policy_bearing_tables
  LOOP
    IF to_regclass('public.' || quote_ident(target_table)) IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I ON public.%I',
      target_table || '_bump_tenant_policy_revision',
      target_table
    );
  END LOOP;
END $rollback$;
--> statement-breakpoint

DROP FUNCTION IF EXISTS "ellmgate_bump_tenant_policy_revision"();
--> statement-breakpoint

ALTER TABLE "tenant" DROP COLUMN IF EXISTS "policy_revision";
--> statement-breakpoint

DELETE FROM "__migration_marker" WHERE "marker" = '0157_tenant_policy_revision';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0157_tenant_policy_revision';
