-- Migration 0048: Contextual Identity & Memory Engine
-- Adds per-user memory store, behavioural profile, and personalisation config.

ALTER TABLE "memory_config"
  ADD COLUMN IF NOT EXISTS "personalisation_enabled" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "max_memories_per_user" integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "memory_retention_days" integer,
  ADD COLUMN IF NOT EXISTS "auto_extract_memories" boolean NOT NULL DEFAULT true;

CREATE TABLE "user_memory" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "content" text NOT NULL,
  "category" varchar(64) NOT NULL DEFAULT 'context',
  "source" varchar(64) NOT NULL DEFAULT 'inferred',
  "confidence" real NOT NULL DEFAULT 1.0,
  "access_count" integer NOT NULL DEFAULT 0,
  "last_accessed_at" timestamp with time zone,
  "expires_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX "user_memory_tenant_user_idx" ON "user_memory" ("tenant_id", "user_id");
CREATE INDEX "user_memory_category_idx" ON "user_memory" ("tenant_id", "user_id", "category");
CREATE INDEX "user_memory_expires_idx" ON "user_memory" ("expires_at") WHERE "expires_at" IS NOT NULL;

CREATE TABLE "user_behaviour_profile" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "expertise_level" varchar(32),
  "preferred_response_style" varchar(32),
  "domain_keywords" text[] NOT NULL DEFAULT '{}',
  "working_patterns" jsonb NOT NULL DEFAULT '{}',
  "total_sessions" integer NOT NULL DEFAULT 0,
  "last_session_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE ("tenant_id", "user_id")
);

CREATE INDEX "user_behaviour_profile_tenant_user_idx" ON "user_behaviour_profile" ("tenant_id", "user_id");
