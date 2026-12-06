CREATE TABLE IF NOT EXISTS "user_provider_credential" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "provider_id" varchar(128) NOT NULL,
  "auth_type" varchar(32) NOT NULL,
  "credential_enc" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "upc_tenant_user_provider_uniq"
  ON "user_provider_credential" ("tenant_id", "user_id", "provider_id");
CREATE INDEX IF NOT EXISTS "upc_tenant_user_idx"
  ON "user_provider_credential" ("tenant_id", "user_id");
