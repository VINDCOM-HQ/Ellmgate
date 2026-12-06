-- Add model_options jsonb column to llm_config for per-model LLM API parameters
-- (temperature bounds, maxOutputTokens, stop sequences, provider-specific settings)
ALTER TABLE "llm_config" ADD COLUMN IF NOT EXISTS "model_options" jsonb NOT NULL DEFAULT '{}'::jsonb;
