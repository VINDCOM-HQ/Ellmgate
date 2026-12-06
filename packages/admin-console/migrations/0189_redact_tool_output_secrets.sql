ALTER TABLE "security_config"
  ADD COLUMN IF NOT EXISTS "redact_tool_output_secrets" boolean NOT NULL DEFAULT true;
