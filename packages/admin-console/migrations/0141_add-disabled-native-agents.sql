ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "disabled_native_agents" jsonb DEFAULT '[]'::jsonb NOT NULL;
