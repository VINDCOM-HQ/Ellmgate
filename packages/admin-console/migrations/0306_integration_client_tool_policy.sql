ALTER TABLE "gateway_mcp_tool_allowlist"
  DROP CONSTRAINT "gateway_mcp_tool_allowlist_kind_check",
  ADD CONSTRAINT "gateway_mcp_tool_allowlist_kind_check"
    CHECK ("capability_kind" IN ('mcp_tool', 'function_tool', 'client_function')),
  DROP CONSTRAINT "gateway_mcp_tool_allowlist_name_check",
  ADD CONSTRAINT "gateway_mcp_tool_allowlist_name_check" CHECK (
    CASE WHEN "capability_kind" = 'client_function' THEN
      char_length("capability_name_normalised") BETWEEN 1 AND 64
      AND "capability_name_normalised" COLLATE "C" !~ '[^A-Za-z0-9_-]'
    ELSE
      char_length(trim("capability_name_normalised")) BETWEEN 1 AND 128
      AND "capability_name_normalised" = lower("capability_name_normalised")
      AND "capability_name_normalised" !~ '[^a-z0-9_./:-]'
      AND "capability_name_normalised" !~ '\.\.'
      AND "capability_name_normalised" !~ '^[/.]'
    END
  ),
  ADD CONSTRAINT "gateway_mcp_tool_allowlist_scoped_key_fk"
    FOREIGN KEY ("tenant_id", "integration_access_key_id")
    REFERENCES "integration_access_key" ("tenant_id", "id") ON DELETE CASCADE NOT VALID;

ALTER TABLE "gateway_mcp_tool_allowlist" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gateway_mcp_tool_allowlist" FORCE ROW LEVEL SECURITY;

CREATE POLICY "gateway_mcp_tool_allowlist_tenant_isolation" ON "gateway_mcp_tool_allowlist"
  FOR ALL USING ("ellmgate_tenant_rls_check"("tenant_id"))
  WITH CHECK ("ellmgate_tenant_rls_check"("tenant_id"));
