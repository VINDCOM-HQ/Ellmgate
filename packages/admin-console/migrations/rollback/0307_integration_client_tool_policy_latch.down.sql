UPDATE "integration_access_key"
SET "allow_client_declared_tools" = false
WHERE "client_tool_policy_configured";

DROP TRIGGER "integration_client_tool_policy_latch" ON "gateway_mcp_tool_allowlist";
DROP FUNCTION "integration_client_tool_policy_latch"();
ALTER TABLE "integration_access_key" DROP COLUMN "client_tool_policy_configured";
DROP INDEX "integration_observed_client_tool_last_seen_idx";

DELETE FROM "__migrations" WHERE "name" = '0307_integration_client_tool_policy_latch';
