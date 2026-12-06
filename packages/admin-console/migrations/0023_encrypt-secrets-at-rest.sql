-- Encrypt MCP server secrets and headers at rest
-- Follows the same pattern as sast_provider.auth_config_encrypted

ALTER TABLE mcp_server ADD COLUMN secrets_enc TEXT;
ALTER TABLE mcp_server ADD COLUMN headers_enc TEXT;

-- Encrypt LLM config provider config (contains API keys) at rest
ALTER TABLE llm_config ADD COLUMN provider_config_enc TEXT;

-- Note: After this migration, run the data migration script to encrypt existing
-- plaintext values from secrets/headers/provider_config into the _enc columns,
-- then clear the plaintext columns. The application code handles both encrypted
-- and plaintext reads for backward compatibility during the transition.
