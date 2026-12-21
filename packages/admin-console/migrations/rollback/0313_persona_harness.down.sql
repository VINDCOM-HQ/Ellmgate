DO $rollback$
BEGIN
  IF to_regclass('public.persona_retirement_note') IS NULL THEN
    RAISE NOTICE '0313_persona_harness rollback: no retirement notes, no persona to restore';
    RETURN;
  END IF;
  PERFORM set_config('app.rls_bypass', 'true', true);
  INSERT INTO "agent_persona"
  SELECT "restored".*
  FROM "persona_retirement_note" AS "note"
  CROSS JOIN LATERAL jsonb_populate_record(NULL::"agent_persona", "note"."persona") AS "restored"
  WHERE "note"."step" = 'removed'
    AND EXISTS (SELECT 1 FROM "tenant" WHERE "tenant"."id" = "note"."tenant_id")
    AND NOT EXISTS (
      SELECT 1 FROM "agent_persona" AS "taken"
      WHERE "taken"."id" = "note"."persona_id"
        OR ("taken"."tenant_id" = "note"."tenant_id" AND "taken"."name" = "restored"."name")
    );
  UPDATE "tenant"
  SET "disabled_native_agents" = coalesce(
    (
      SELECT jsonb_agg("entry")
      FROM jsonb_array_elements("tenant"."disabled_native_agents") AS "entry"
      WHERE NOT EXISTS (
        SELECT 1 FROM "persona_retirement_note" AS "note"
        WHERE "note"."tenant_id" = "tenant"."id"
          AND "note"."switched_off"
          AND to_jsonb("note"."name") = "entry"
      )
    ),
    '[]'::jsonb
  )
  WHERE jsonb_typeof("tenant"."disabled_native_agents") = 'array'
    AND EXISTS (
      SELECT 1 FROM "persona_retirement_note" AS "note"
      WHERE "note"."tenant_id" = "tenant"."id" AND "note"."switched_off"
    );
END $rollback$;
--> statement-breakpoint
DROP TABLE IF EXISTS "persona_retirement_note";
--> statement-breakpoint
DROP TABLE IF EXISTS "persona_availability";
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_improvement_policy_size_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_improvement_policy_object_check";
--> statement-breakpoint
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "improvement_policy";
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_harness_size_check";
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP CONSTRAINT IF EXISTS "agent_persona_harness_object_check";
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP COLUMN IF EXISTS "former_built_in";
--> statement-breakpoint
ALTER TABLE "agent_persona" DROP COLUMN IF EXISTS "harness";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0313_persona_harness';
