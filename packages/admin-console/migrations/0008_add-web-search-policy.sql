CREATE TABLE IF NOT EXISTS "web_search_policy" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "mode" varchar(20) NOT NULL DEFAULT 'blocklist',
  "blocked_domains" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "blocked_categories" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allowed_domains" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "web_search_policy_tenant_uniq" UNIQUE("tenant_id")
);
