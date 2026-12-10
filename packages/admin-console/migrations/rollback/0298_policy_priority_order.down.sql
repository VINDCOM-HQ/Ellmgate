DO $mig$
BEGIN
  IF to_regclass('public.policy_priority_renumbering') IS NOT NULL THEN
    DROP POLICY IF EXISTS "policy_priority_renumbering_tenant_isolation" ON "policy_priority_renumbering";
    ALTER TABLE "policy_priority_renumbering" NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE "policy_priority_renumbering" DISABLE ROW LEVEL SECURITY;
  END IF;
END
$mig$;
--> statement-breakpoint

ALTER TABLE "policy" DROP CONSTRAINT IF EXISTS "policy_priority_unique";
--> statement-breakpoint

DO $mig$
BEGIN
  IF to_regclass('"policy_priority_renumbering"') IS NOT NULL THEN
    UPDATE "policy" AS "stored"
    SET "priority" = "renumbered"."from_priority"
    FROM "policy_priority_renumbering" AS "renumbered"
    WHERE "renumbered"."policy_id" = "stored"."id"
      AND "renumbered"."tenant_id" = "stored"."tenant_id"
      AND "stored"."priority" = "renumbered"."to_priority";
  END IF;
END
$mig$;
--> statement-breakpoint

DROP TABLE IF EXISTS "policy_priority_renumbering";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0298_policy_priority_order';
