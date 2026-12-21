ALTER TABLE integration_access_key ADD COLUMN client_execution_rules jsonb NOT NULL DEFAULT '[]'::jsonb
  CONSTRAINT integration_client_execution_rules_valid CHECK (
    jsonb_typeof(client_execution_rules) = 'array'
    AND jsonb_array_length(client_execution_rules) <= 32
    AND octet_length(client_execution_rules::text) <= 16384
  );

ALTER TABLE integration_access_key NO FORCE ROW LEVEL SECURITY;
ALTER TABLE gateway_mcp_tool_allowlist NO FORCE ROW LEVEL SECURITY;

INSERT INTO gateway_mcp_tool_allowlist (tenant_id, integration_access_key_id, capability_kind, capability_name_normalised, is_allowed, enabled)
SELECT k.tenant_id, k.id, 'client_function', mapping.tool, false, true
FROM integration_access_key k JOIN (VALUES
  ('block-shell-v1', 'shell'), ('block-code-v1', 'execute'),
  ('block-shell-code-v1', 'shell'), ('block-shell-code-v1', 'execute')
) AS mapping(profile, tool) ON k.client_execution_profile = mapping.profile
ON CONFLICT (tenant_id, integration_access_key_id, capability_kind, capability_name_normalised)
DO UPDATE SET is_allowed = false, enabled = true, updated_at = now();

ALTER TABLE gateway_mcp_tool_allowlist FORCE ROW LEVEL SECURITY;
ALTER TABLE integration_access_key FORCE ROW LEVEL SECURITY;
ALTER TABLE integration_access_key DROP COLUMN client_execution_profile;
