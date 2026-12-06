CREATE TABLE IF NOT EXISTS "enrollment_token" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "token_hash" varchar(128) NOT NULL,
  "token_enc" text NOT NULL,
  "label" varchar(255) NOT NULL,
  "max_activations" integer NOT NULL DEFAULT 0,
  "activation_count" integer NOT NULL DEFAULT 0,
  "expires_at" timestamp with time zone,
  "revoked" boolean NOT NULL DEFAULT false,
  "created_by" uuid NOT NULL,
  "created_by_email" varchar(320),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "enrollment_token_token_hash_unique" UNIQUE("token_hash")
);

CREATE INDEX IF NOT EXISTS "enrollment_token_tenant_idx" ON "enrollment_token" ("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_token_hash_idx" ON "enrollment_token" ("token_hash");
CREATE INDEX IF NOT EXISTS "enrollment_token_expires_idx" ON "enrollment_token" ("expires_at");

CREATE TABLE IF NOT EXISTS "enrollment_activation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "token_id" uuid NOT NULL REFERENCES "enrollment_token"("id") ON DELETE CASCADE,
  "hostname" varchar(255) NOT NULL,
  "platform" varchar(64) NOT NULL,
  "arch" varchar(32) NOT NULL,
  "agent_version" varchar(64),
  "ip_address" varchar(45),
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "enrollment_activation_tenant_idx" ON "enrollment_activation" ("tenant_id");
CREATE INDEX IF NOT EXISTS "enrollment_activation_token_idx" ON "enrollment_activation" ("token_id");
