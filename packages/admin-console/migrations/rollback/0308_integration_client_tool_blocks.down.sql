ALTER TABLE "integration_access_key" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "gateway_mcp_tool_allowlist" NO FORCE ROW LEVEL SECURITY;

UPDATE "integration_access_key" AS key
SET "allow_client_declared_tools" = key."client_tools_enabled",
    "client_tool_policy_configured" = NOT key."client_tools_enabled" OR EXISTS (
      SELECT 1 FROM "gateway_mcp_tool_allowlist" AS rule
      WHERE rule."tenant_id" = key."tenant_id"
        AND rule."integration_access_key_id" = key."id"
        AND rule."capability_kind" = 'client_function'
        AND rule."enabled" AND NOT rule."is_allowed"
    );

UPDATE "gateway_mcp_tool_allowlist" AS rule
SET "enabled" = false
FROM "integration_access_key" AS key
WHERE key."tenant_id" = rule."tenant_id"
  AND key."id" = rule."integration_access_key_id"
  AND NOT key."client_tools_enabled"
  AND rule."capability_kind" = 'client_function'
  AND rule."is_allowed";

ALTER TABLE "integration_access_key" DROP COLUMN "client_tools_enabled";

CREATE FUNCTION "integration_client_tool_policy_latch"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."capability_kind" = 'client_function' THEN
    UPDATE "integration_access_key"
    SET "client_tool_policy_configured" = true
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."integration_access_key_id";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "integration_client_tool_policy_latch"
AFTER INSERT OR UPDATE ON "gateway_mcp_tool_allowlist"
FOR EACH ROW EXECUTE FUNCTION "integration_client_tool_policy_latch"();

ALTER TABLE "integration_access_key" FORCE ROW LEVEL SECURITY;
ALTER TABLE "gateway_mcp_tool_allowlist" FORCE ROW LEVEL SECURITY;

DELETE FROM "__migrations" WHERE "name" = '0308_integration_client_tool_blocks';
