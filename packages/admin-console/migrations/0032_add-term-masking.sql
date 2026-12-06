ALTER TABLE "security_config"
ADD COLUMN IF NOT EXISTS "term_masking" jsonb NOT NULL DEFAULT '{"enabled": false, "terms": []}'::jsonb;
