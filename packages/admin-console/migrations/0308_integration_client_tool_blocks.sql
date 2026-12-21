ALTER TABLE "integration_access_key"
  ADD COLUMN "client_tools_enabled" boolean NOT NULL DEFAULT true;

ALTER TABLE "integration_access_key" NO FORCE ROW LEVEL SECURITY;

UPDATE "integration_access_key"
SET "client_tools_enabled" = "allow_client_declared_tools" OR "client_tool_policy_configured";

ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY;

DROP TRIGGER "integration_client_tool_policy_latch" ON "gateway_mcp_tool_allowlist";
DROP FUNCTION "integration_client_tool_policy_latch"();
