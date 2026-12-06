ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "shadow_ai_discovery" jsonb NOT NULL DEFAULT '{"enabled": false, "scanIntervalMinutes": 30}'::jsonb;
