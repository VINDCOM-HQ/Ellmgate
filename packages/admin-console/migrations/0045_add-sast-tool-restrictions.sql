-- Add tool_restrictions jsonb column to sast_provider for per-provider tool allow/deny lists
ALTER TABLE "sast_provider" ADD COLUMN IF NOT EXISTS "tool_restrictions" jsonb NOT NULL DEFAULT '[]'::jsonb;
