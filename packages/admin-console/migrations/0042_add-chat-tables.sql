-- Chat session: tracks user conversations
CREATE TABLE IF NOT EXISTS "chat_session" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "title" varchar(500) NOT NULL DEFAULT 'New chat',
  "parent_id" uuid,
  "model_provider" varchar(128),
  "model_id" varchar(255),
  "persona" varchar(128),
  "archived_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "chat_session_tenant_idx" ON "chat_session" ("tenant_id");
CREATE INDEX IF NOT EXISTS "chat_session_user_idx" ON "chat_session" ("tenant_id", "user_id");
CREATE INDEX IF NOT EXISTS "chat_session_updated_idx" ON "chat_session" ("tenant_id", "user_id", "updated_at" DESC);

-- Chat message: individual messages within a session
CREATE TABLE IF NOT EXISTS "chat_message" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL REFERENCES "chat_session"("id") ON DELETE CASCADE,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "role" varchar(20) NOT NULL,
  "agent" varchar(128),
  "model_provider" varchar(128),
  "model_id" varchar(255),
  "tokens_input" integer NOT NULL DEFAULT 0,
  "tokens_output" integer NOT NULL DEFAULT 0,
  "tokens_reasoning" integer NOT NULL DEFAULT 0,
  "cost_micro_cents" bigint NOT NULL DEFAULT 0,
  "finish_reason" varchar(64),
  "sort_key" varchar(32) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "chat_message_session_idx" ON "chat_message" ("session_id");
CREATE INDEX IF NOT EXISTS "chat_message_sort_idx" ON "chat_message" ("session_id", "sort_key");

-- Chat message part: content fragments within a message
CREATE TABLE IF NOT EXISTS "chat_message_part" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_id" uuid NOT NULL REFERENCES "chat_message"("id") ON DELETE CASCADE,
  "session_id" uuid NOT NULL REFERENCES "chat_session"("id") ON DELETE CASCADE,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "type" varchar(32) NOT NULL,
  "content" text,
  "metadata" jsonb,
  "sort_key" varchar(32) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "chat_part_message_idx" ON "chat_message_part" ("message_id");
CREATE INDEX IF NOT EXISTS "chat_part_session_idx" ON "chat_message_part" ("session_id");
