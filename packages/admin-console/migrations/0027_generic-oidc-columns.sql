-- Generic OIDC columns: Add IdP-agnostic columns alongside Entra-specific ones.
-- Old columns (entra_directory_id, entra_object_id, entra_group_ids) are preserved
-- for rollback safety. All writes dual-write to both old and new columns.
-- Old columns will be dropped in a future migration after soak period.

-- tenant: add idp_type + idp_directory_id
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "idp_type" varchar(32) NOT NULL DEFAULT 'entra';
ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "idp_directory_id" text;
UPDATE "tenant" SET "idp_directory_id" = "entra_directory_id"::text WHERE "idp_directory_id" IS NULL;
ALTER TABLE "tenant" ALTER COLUMN "idp_directory_id" SET NOT NULL;
CREATE INDEX IF NOT EXISTS "tenant_idp_directory_idx" ON "tenant" ("idp_directory_id");

-- user: add idp_user_id
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "idp_user_id" text;
UPDATE "user" SET "idp_user_id" = "entra_object_id"::text WHERE "idp_user_id" IS NULL;
ALTER TABLE "user" ALTER COLUMN "idp_user_id" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "user_tenant_idp_user_idx" ON "user" ("tenant_id", "idp_user_id");

-- role: add idp_group_ids
ALTER TABLE "role" ADD COLUMN IF NOT EXISTS "idp_group_ids" jsonb NOT NULL DEFAULT '[]'::jsonb;
UPDATE "role" SET "idp_group_ids" = "entra_group_ids" WHERE "idp_group_ids" = '[]'::jsonb AND "entra_group_ids" != '[]'::jsonb;
