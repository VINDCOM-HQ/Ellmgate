CREATE TABLE IF NOT EXISTS "__migration_marker" (
  "marker" text PRIMARY KEY,
  "applied_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "ellmgate_mcp_server_slug_default"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  base text;
  candidate text;
  suffix integer := 0;
BEGIN
  IF NEW."slug" IS NOT NULL AND NEW."slug" <> '' THEN
    RETURN NEW;
  END IF;

  base := regexp_replace(lower(coalesce(NEW."name", '')), '[^a-z0-9]+', '-', 'g');
  base := regexp_replace(base, '(^-+)|(-+$)', '', 'g');
  base := left(base, 52);

  IF base = '' OR base !~ '^[a-z0-9]' THEN
    base := 'mcp-' || left(replace(NEW."id"::text, '-', ''), 12);
  END IF;

  candidate := base;

  WHILE EXISTS (
    SELECT 1 FROM "mcp_server" s WHERE s."tenant_id" = NEW."tenant_id" AND s."slug" = candidate
  ) LOOP
    suffix := suffix + 1;
    candidate := base || '-' || suffix::text;
  END LOOP;

  NEW."slug" := candidate;
  RETURN NEW;
END;
$fn$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "ellmgate_mcp_server_slug_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF OLD."slug" IS NOT NULL AND NEW."slug" IS DISTINCT FROM OLD."slug" THEN
    RAISE EXCEPTION 'mcp_server.slug is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$fn$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'mcp_server'
      AND t.tgname = 'mcp_server_slug_default'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "mcp_server_slug_default"
      BEFORE INSERT ON "mcp_server"
      FOR EACH ROW EXECUTE FUNCTION "ellmgate_mcp_server_slug_default"();
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'mcp_server'
      AND t.tgname = 'mcp_server_slug_immutable'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "mcp_server_slug_immutable"
      BEFORE UPDATE ON "mcp_server"
      FOR EACH ROW EXECUTE FUNCTION "ellmgate_mcp_server_slug_immutable"();
  END IF;
END $mig$;
--> statement-breakpoint

DO $mig$
DECLARE
  target RECORD;
  base text;
  candidate text;
  suffix integer;
BEGIN
  IF EXISTS (SELECT 1 FROM "__migration_marker" WHERE "marker" = '0159_mcp_server_identity_repair') THEN
    RETURN;
  END IF;

  WITH ranked AS (
    SELECT "id",
           row_number() OVER (
             PARTITION BY "tenant_id", "name"
             ORDER BY "enabled" DESC, "updated_at" DESC, "id"
           ) AS rn
    FROM "mcp_server"
  )
  UPDATE "mcp_server" m
  SET "original_name" = coalesce(m."original_name", m."name"),
      "name" = left(m."name", 100) || '-dup-' || left(m."id"::text, 8),
      "enabled" = false,
      "approval_state" = 'archived',
      "archived_reason" = 'duplicate_name'
  FROM ranked r
  WHERE m."id" = r."id" AND r.rn > 1;

  FOR target IN SELECT "id", "tenant_id", "name" FROM "mcp_server" WHERE "slug" IS NULL ORDER BY "created_at", "id"
  LOOP
    base := regexp_replace(lower(coalesce(target."name", '')), '[^a-z0-9]+', '-', 'g');
    base := regexp_replace(base, '(^-+)|(-+$)', '', 'g');
    base := left(base, 52);

    IF base = '' OR base !~ '^[a-z0-9]' THEN
      base := 'mcp-' || left(replace(target."id"::text, '-', ''), 12);
    END IF;

    candidate := base;
    suffix := 0;

    WHILE EXISTS (
      SELECT 1 FROM "mcp_server" s WHERE s."tenant_id" = target."tenant_id" AND s."slug" = candidate
    ) LOOP
      suffix := suffix + 1;
      candidate := base || '-' || suffix::text;
    END LOOP;

    UPDATE "mcp_server" SET "slug" = candidate WHERE "id" = target."id";
  END LOOP;

  INSERT INTO "__migration_marker" ("marker") VALUES ('0159_mcp_server_identity_repair');
END $mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_tenant_name_uniq" ON "mcp_server" ("tenant_id", "name");
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped creating mcp_server_tenant_name_uniq: duplicate (tenant_id, name) rows remain -- run the MCP pre-flight report, resolve them, then retry';
END $mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_tenant_slug_uniq" ON "mcp_server" ("tenant_id", "slug");
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped creating mcp_server_tenant_slug_uniq: duplicate (tenant_id, slug) rows remain';
END $mig$;
--> statement-breakpoint

ALTER TABLE "mcp_server" ALTER COLUMN "slug" SET DEFAULT '';
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "mcp_server" WHERE "slug" IS NULL) THEN
    ALTER TABLE "mcp_server" ALTER COLUMN "slug" SET NOT NULL;
  ELSE
    RAISE NOTICE 'Skipped mcp_server.slug SET NOT NULL: rows without a slug remain';
  END IF;
END $mig$;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_slug_shape_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_slug_shape_check"
      CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,63}$');
  END IF;
END $mig$;
