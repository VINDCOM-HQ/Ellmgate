DO $rollback$
DECLARE
  "note" record;
  "changed_keys" text[];
  "restored" jsonb;
BEGIN
  IF to_regclass('public.role_permission_migration_note') IS NULL THEN
    RAISE NOTICE '0276_built_in_admin_roles rollback: no migration notes, nothing to undo';
    RETURN;
  END IF;
  FOR "note" IN
    SELECT * FROM "role_permission_migration_note" WHERE "migration" = '0276_built_in_admin_roles' ORDER BY "id" DESC
  LOOP
    IF "note"."step" = 'seeded' THEN
      DELETE FROM "role" WHERE "id" = "note"."role_id" AND "is_system" = true;
      CONTINUE;
    END IF;
    SELECT coalesce(array_agg("keys"."key"), ARRAY[]::text[]) INTO "changed_keys"
    FROM (
      SELECT "key" FROM jsonb_each(coalesce("note"."permissions_before", '{}'::jsonb))
      UNION
      SELECT "key" FROM jsonb_each("note"."permissions_after")
    ) AS "keys"
    WHERE coalesce("note"."permissions_before", '{}'::jsonb) -> "keys"."key"
      IS DISTINCT FROM "note"."permissions_after" -> "keys"."key";
    SELECT coalesce(jsonb_object_agg("before"."key", "before"."value"), '{}'::jsonb) INTO "restored"
    FROM jsonb_each(coalesce("note"."permissions_before", '{}'::jsonb)) AS "before"
    WHERE "before"."key" = ANY ("changed_keys");
    UPDATE "role" AS "target"
    SET "permissions" = ("target"."permissions" - "changed_keys") || "restored",
        "is_system" = coalesce("note"."system_before", "target"."is_system"),
        "name" = CASE
          WHEN "note"."name_before" IS NOT NULL
            AND "note"."name_before" <> "target"."name"
            AND NOT EXISTS (
              SELECT 1 FROM "role" AS "taken"
              WHERE "taken"."tenant_id" = "target"."tenant_id"
                AND "taken"."name" = "note"."name_before"
                AND "taken"."id" <> "target"."id"
            )
          THEN "note"."name_before"
          ELSE "target"."name"
        END
    WHERE "target"."id" = "note"."role_id";
  END LOOP;
END $rollback$;
--> statement-breakpoint
DROP TABLE IF EXISTS "role_permission_migration_note";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0276_built_in_admin_roles';
