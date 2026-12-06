CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

DO $mig$
DECLARE
  target_table text;
  trigger_name text;
  policy_bearing_tables CONSTANT text[] := ARRAY[
    'policy',
    'role',
    'role_subject_assignment',
    'tool_permission',
    'mcp_server',
    'gateway_mcp_tool_allowlist'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0157_tenant_policy_revision') THEN
    RETURN;
  END IF;

  ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "policy_revision" bigint DEFAULT 0 NOT NULL;

  CREATE OR REPLACE FUNCTION "ellmgate_bump_tenant_policy_revision"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $fn$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      UPDATE "tenant" SET "policy_revision" = "policy_revision" + 1 WHERE "id" = OLD."tenant_id";
      RETURN OLD;
    END IF;

    UPDATE "tenant" SET "policy_revision" = "policy_revision" + 1 WHERE "id" = NEW."tenant_id";

    IF TG_OP = 'UPDATE' AND OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id" THEN
      UPDATE "tenant" SET "policy_revision" = "policy_revision" + 1 WHERE "id" = OLD."tenant_id";
    END IF;

    RETURN NEW;
  END;
  $fn$;

  FOREACH target_table IN ARRAY policy_bearing_tables
  LOOP
    IF to_regclass('public.' || quote_ident(target_table)) IS NULL THEN
      CONTINUE;
    END IF;

    trigger_name := target_table || '_bump_tenant_policy_revision';

    IF EXISTS (
      SELECT 1
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = target_table
        AND t.tgname = trigger_name
        AND NOT t.tgisinternal
    ) THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION "ellmgate_bump_tenant_policy_revision"()',
      trigger_name,
      target_table
    );
  END LOOP;

  INSERT INTO "__migration_marker" ("marker") VALUES ('0157_tenant_policy_revision');
END $mig$;
