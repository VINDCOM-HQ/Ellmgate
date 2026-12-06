ALTER TABLE "policy" ADD COLUMN IF NOT EXISTS "user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
