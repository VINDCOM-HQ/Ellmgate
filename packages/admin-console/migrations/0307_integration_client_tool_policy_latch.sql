ALTER TABLE "integration_access_key"
  ADD COLUMN "client_tool_policy_configured" boolean NOT NULL DEFAULT false;

UPDATE "integration_access_key" AS key
SET "client_tool_policy_configured" = true
WHERE EXISTS (
  SELECT 1 FROM "gateway_mcp_tool_allowlist" AS rule
  WHERE rule."tenant_id" = key."tenant_id"
    AND rule."integration_access_key_id" = key."id"
    AND rule."capability_kind" = 'client_function'
);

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

CREATE INDEX "integration_observed_client_tool_last_seen_idx"
ON "integration_observed_client_tool" ("tenant_id", "last_seen_at");
