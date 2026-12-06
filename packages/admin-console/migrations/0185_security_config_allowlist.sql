ALTER TABLE "security_config"
  ADD COLUMN IF NOT EXISTS "allowlist" jsonb NOT NULL DEFAULT '[]'::jsonb;
