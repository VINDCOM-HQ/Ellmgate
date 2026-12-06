CREATE TABLE IF NOT EXISTS "integration_access_key" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "acting_user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "token_hash" varchar(128) NOT NULL,
  "label" varchar(255) NOT NULL,
  "role_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allowed_model_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "expires_at" timestamp with time zone,
  "revoked" boolean NOT NULL DEFAULT false,
  "ip_allowlist" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "rate_limit_rpm" integer,
  "created_by" uuid NOT NULL,
  "created_by_email" varchar(320),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "integration_access_key_token_hash_unique" UNIQUE("token_hash")
);

CREATE INDEX IF NOT EXISTS "integration_access_key_tenant_idx" ON "integration_access_key" ("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "integration_access_key_hash_idx" ON "integration_access_key" ("token_hash");
CREATE INDEX IF NOT EXISTS "integration_access_key_expires_idx" ON "integration_access_key" ("expires_at");
CREATE INDEX IF NOT EXISTS "integration_access_key_acting_user_idx" ON "integration_access_key" ("acting_user_id");
