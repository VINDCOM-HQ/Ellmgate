ALTER TABLE "integration_access_key"
  ADD COLUMN IF NOT EXISTS "mcp_server_names" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "allow_client_declared_tools" boolean NOT NULL DEFAULT false;
