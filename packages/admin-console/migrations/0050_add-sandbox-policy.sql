-- Sandbox Policy
-- Per-scope (hostname / group / user) sandbox enforcement rules. Resolution
-- is performed client-side in the agent using the raw entries returned by the
-- admin console, so both admin and user preferences can be merged.

-- Create enum types (idempotent for upgrade paths)
DO $$ BEGIN
  CREATE TYPE "sandbox_scope" AS ENUM ('hostname', 'group', 'user');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "sandbox_mode" AS ENUM ('off', 'workspace', 'strict');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "sandbox_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "scope" "sandbox_scope" NOT NULL,
  "scope_id" varchar(255) NOT NULL,
  "mode" "sandbox_mode" NOT NULL DEFAULT 'off',
  "allow_network" boolean NOT NULL DEFAULT false,
  "allow_hosts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allow_paths" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "reason" text,
  "created_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_by_email" varchar(320),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "sandbox_policy_tenant_idx" ON "sandbox_policy" ("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_policy_tenant_scope_scope_id_idx"
  ON "sandbox_policy" ("tenant_id", "scope", "scope_id");
