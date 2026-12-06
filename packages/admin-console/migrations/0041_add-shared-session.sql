CREATE TABLE IF NOT EXISTS "shared_session" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "shared_by_user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "shared_by_email" varchar(320) NOT NULL,
  "title" varchar(500) NOT NULL,
  "tag" varchar(100),
  "exported_at" bigint NOT NULL,
  "bundle_size" integer NOT NULL,
  "total_messages" integer NOT NULL DEFAULT 0,
  "total_parts" integer NOT NULL DEFAULT 0,
  "tool_calls" integer NOT NULL DEFAULT 0,
  "duration" integer NOT NULL DEFAULT 0,
  "files_modified" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "bundle" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "shared_session_tenant_idx" ON "shared_session" ("tenant_id");
CREATE INDEX IF NOT EXISTS "shared_session_tag_idx" ON "shared_session" ("tenant_id", "tag");
