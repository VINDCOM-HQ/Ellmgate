ALTER TABLE "chat_session" ADD COLUMN IF NOT EXISTS "auth_session_id" varchar(64);
CREATE INDEX IF NOT EXISTS "chat_session_auth_session_idx" ON "chat_session" ("tenant_id", "user_id", "auth_session_id");
