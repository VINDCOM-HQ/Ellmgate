ALTER TABLE "gateway_mcp_tool_allowlist"
  DROP CONSTRAINT "gateway_mcp_tool_allowlist_kind_check",
  ADD CONSTRAINT "gateway_mcp_tool_allowlist_kind_check"
    CHECK ("capability_kind" IN ('mcp_tool', 'function_tool')) NOT VALID;

DROP POLICY "gateway_mcp_tool_allowlist_tenant_isolation" ON "gateway_mcp_tool_allowlist";
ALTER TABLE "gateway_mcp_tool_allowlist" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "gateway_mcp_tool_allowlist" DISABLE ROW LEVEL SECURITY;

ALTER TABLE "gateway_mcp_tool_allowlist"
  DROP CONSTRAINT "gateway_mcp_tool_allowlist_scoped_key_fk",
  DROP CONSTRAINT "gateway_mcp_tool_allowlist_name_check",
  ADD CONSTRAINT "gateway_mcp_tool_allowlist_name_check" CHECK (
    char_length(trim("capability_name_normalised")) BETWEEN 1 AND 128
    AND "capability_name_normalised" = lower("capability_name_normalised")
    AND "capability_name_normalised" !~ '[^a-z0-9_./:-]'
    AND "capability_name_normalised" !~ '\.\.'
    AND "capability_name_normalised" !~ '^[/.]'
  ) NOT VALID;

DELETE FROM "__migrations" WHERE "name" = '0306_integration_client_tool_policy';
