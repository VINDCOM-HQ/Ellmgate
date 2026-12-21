ALTER TABLE integration_access_key ADD COLUMN client_execution_profile text NOT NULL DEFAULT 'standard'
  CONSTRAINT integration_client_execution_profile_valid
  CHECK (client_execution_profile IN ('standard', 'block-shell-v1', 'block-code-v1', 'block-shell-code-v1'));

ALTER TABLE integration_access_key NO FORCE ROW LEVEL SECURITY;
UPDATE integration_access_key SET client_tools_enabled = false WHERE client_execution_rules <> '[]'::jsonb;
ALTER TABLE integration_access_key FORCE ROW LEVEL SECURITY;
ALTER TABLE integration_access_key DROP COLUMN client_execution_rules;

DELETE FROM "__migrations" WHERE "name" = '0311_integration_client_execution_rules';
