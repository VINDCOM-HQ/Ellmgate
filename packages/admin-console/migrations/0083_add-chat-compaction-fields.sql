ALTER TABLE "chat_message" ADD COLUMN IF NOT EXISTS "summary" boolean NOT NULL DEFAULT false;
ALTER TABLE "chat_message" ADD COLUMN IF NOT EXISTS "parent_message_id" uuid REFERENCES "chat_message"("id") ON DELETE SET NULL;
ALTER TABLE "chat_message" ADD COLUMN IF NOT EXISTS "mode" varchar(32);

ALTER TABLE "chat_session" ADD COLUMN IF NOT EXISTS "last_compacted_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "chat_message_summary_idx" ON "chat_message" ("session_id", "summary");
