CREATE TABLE IF NOT EXISTS "policy_priority_renumbering" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "policy_id" uuid NOT NULL,
  "from_priority" integer NOT NULL,
  "to_priority" integer NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "audited_at" timestamptz
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "policy_priority_renumbering_unaudited_idx"
  ON "policy_priority_renumbering" ("tenant_id")
  WHERE "audited_at" IS NULL;
--> statement-breakpoint

DO $mig$
DECLARE
  "ordered" record;
  "current_tenant" uuid := NULL;
  "last_priority" integer := NULL;
  "next_priority" integer;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'policy_priority_unique') THEN
    RETURN;
  END IF;
  FOR "ordered" IN
    SELECT
      "stored"."id",
      "stored"."tenant_id",
      "stored"."priority"
    FROM "policy" AS "stored"
    WHERE "stored"."type" NOT IN ('content_filter', 'attachment')
    ORDER BY
      "stored"."tenant_id",
      "stored"."priority",
      CASE
        WHEN jsonb_typeof("stored"."user_ids") = 'array' AND jsonb_array_length("stored"."user_ids") > 0 THEN 2
        WHEN jsonb_typeof("stored"."role_ids") = 'array' AND jsonb_array_length("stored"."role_ids") > 0 THEN 1
        ELSE 0
      END,
      GREATEST(
        CASE
          WHEN jsonb_typeof("stored"."controls") = 'array' AND jsonb_array_length("stored"."controls") > 0 THEN 3
          ELSE 0
        END,
        COALESCE(
          (
            SELECT max(
              CASE "rule" ->> 'action'
                WHEN 'deny' THEN 3
                WHEN 'ask' THEN 2
                WHEN 'ask_allow_session' THEN 1
                ELSE 0
              END
            )
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof("stored"."rules") = 'array' THEN "stored"."rules" ELSE '[]'::jsonb END
            ) AS "listed"("rule")
          ),
          0
        )
      ),
      "stored"."created_at",
      "stored"."id"
  LOOP
    IF "current_tenant" IS DISTINCT FROM "ordered"."tenant_id" THEN
      "current_tenant" := "ordered"."tenant_id";
      "last_priority" := NULL;
    END IF;
    "next_priority" := CASE
      WHEN "last_priority" IS NULL THEN "ordered"."priority"
      ELSE GREATEST("ordered"."priority", "last_priority" + 1)
    END;
    IF "next_priority" <> "ordered"."priority" THEN
      INSERT INTO "policy_priority_renumbering" ("tenant_id", "policy_id", "from_priority", "to_priority")
      VALUES ("ordered"."tenant_id", "ordered"."id", "ordered"."priority", "next_priority");
      UPDATE "policy" SET "priority" = "next_priority" WHERE "id" = "ordered"."id";
    END IF;
    "last_priority" := "next_priority";
  END LOOP;

  ALTER TABLE "policy" ADD CONSTRAINT "policy_priority_unique"
    EXCLUDE USING btree ("tenant_id" WITH =, "priority" WITH =)
    WHERE ("type" NOT IN ('content_filter', 'attachment'))
    DEFERRABLE INITIALLY IMMEDIATE;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "policy_priority_renumbering" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "policy_priority_renumbering" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'policy_priority_renumbering' AND policyname = 'policy_priority_renumbering_tenant_isolation'
  ) THEN
    CREATE POLICY "policy_priority_renumbering_tenant_isolation" ON "policy_priority_renumbering"
      FOR ALL
      USING ("ellmgate_tenant_rls_check"("tenant_id"))
      WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
  END IF;
END
$mig$;
