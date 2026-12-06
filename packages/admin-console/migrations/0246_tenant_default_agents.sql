ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "default_agents" jsonb DEFAULT '{}'::jsonb NOT NULL;
