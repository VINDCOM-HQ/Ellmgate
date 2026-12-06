ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "is_owner" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "must_change_password" boolean NOT NULL DEFAULT false;--> statement-breakpoint
UPDATE "user" SET "is_owner" = true WHERE "id" = (SELECT "id" FROM "user" WHERE "auth_source" = 'local' ORDER BY "created_at" ASC LIMIT 1);--> statement-breakpoint
DROP INDEX IF EXISTS "user_single_local_owner_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_single_owner_idx" ON "user" ("is_owner") WHERE "is_owner";--> statement-breakpoint
UPDATE "role" SET "idp_group_ids" = '["local_admin_group"]'::jsonb, "entra_group_ids" = '["local_admin_group"]'::jsonb WHERE "name" = 'Admin' AND "tenant_id" IN (SELECT DISTINCT "tenant_id" FROM "user" WHERE "auth_source" = 'local');
