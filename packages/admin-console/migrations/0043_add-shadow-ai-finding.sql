-- Shadow AI finding: tracks unauthorized AI tool usage detected on endpoints
CREATE TABLE IF NOT EXISTS "shadow_ai_finding" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "agent_id" uuid REFERENCES "agent_registration"("id") ON DELETE CASCADE,
  "hostname" varchar(255) NOT NULL,
  "platform" varchar(16) NOT NULL,
  "findings" jsonb NOT NULL DEFAULT '[]',
  "last_scanned_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "shadow_ai_tenant_idx" ON "shadow_ai_finding" ("tenant_id");
CREATE INDEX IF NOT EXISTS "shadow_ai_user_idx" ON "shadow_ai_finding" ("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "shadow_ai_tenant_user_host_idx" ON "shadow_ai_finding" ("tenant_id", "user_id", "hostname");
