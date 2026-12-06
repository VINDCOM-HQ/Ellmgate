ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "tokens_valid_after" timestamptz;
