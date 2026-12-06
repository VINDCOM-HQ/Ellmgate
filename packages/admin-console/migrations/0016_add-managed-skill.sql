CREATE TABLE IF NOT EXISTS "managed_skill" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "description" varchar(512) NOT NULL,
  "content" text NOT NULL,
  "disabled" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "managed_skill_tenant_idx" ON "managed_skill" ("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "managed_skill_tenant_name_uniq" ON "managed_skill" ("tenant_id", "name");

-- Clean up orphaned skills entries from managed_config_list (replaced by managed_skill table)
DELETE FROM "managed_config_list" WHERE "config_key" = 'skills';
