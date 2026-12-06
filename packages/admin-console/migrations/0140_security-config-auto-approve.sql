ALTER TABLE "security_config" ADD COLUMN IF NOT EXISTS "auto_approve_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL;
