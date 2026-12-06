ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "is_deployment_tenant" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "tenant_deployment_singleton_idx"
  ON "tenant" ("is_deployment_tenant")
  WHERE "is_deployment_tenant";
--> statement-breakpoint

UPDATE "tenant" SET "is_deployment_tenant" = true
WHERE "id" = (
    SELECT "id" FROM "tenant"
    WHERE "enabled" = true
    ORDER BY "created_at" ASC, "id" ASC
    LIMIT 1
  )
  AND NOT EXISTS (SELECT 1 FROM "tenant" WHERE "is_deployment_tenant");
