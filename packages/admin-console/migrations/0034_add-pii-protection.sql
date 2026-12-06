ALTER TABLE "security_config"
ADD COLUMN IF NOT EXISTS "pii_protection" jsonb NOT NULL DEFAULT '{"enabled": false, "action": "redact"}'::jsonb;
