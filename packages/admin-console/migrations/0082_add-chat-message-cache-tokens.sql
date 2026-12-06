ALTER TABLE "chat_message" ADD COLUMN IF NOT EXISTS "tokens_cache_read" integer NOT NULL DEFAULT 0;
ALTER TABLE "chat_message" ADD COLUMN IF NOT EXISTS "tokens_cache_write" integer NOT NULL DEFAULT 0;
