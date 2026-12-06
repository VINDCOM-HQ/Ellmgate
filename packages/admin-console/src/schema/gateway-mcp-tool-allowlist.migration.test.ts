import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationPath = join(repoRoot, "packages/admin-console/migrations/0148_add_gateway_mcp_tool_allowlist.sql")
const rollbackPath = join(
  repoRoot,
  "packages/admin-console/migrations/rollback/0148_add_gateway_mcp_tool_allowlist.down.sql",
)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/gateway-mcp-tool-allowlist.sql.ts")

describe("gateway MCP tool allowlist migration", () => {
  it("ships Admin DB migration with tenant/key uniqueness and no payload columns", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
    const sql = readFileSync(migrationPath, "utf8")
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "gateway_mcp_tool_allowlist"')
    expect(sql).toContain("gateway_mcp_tool_allowlist_tenant_key_cap_uniq")
    expect(sql).toContain("gateway_mcp_tool_allowlist_tenant_key_idx")
    expect(sql).toContain("gateway_mcp_tool_allowlist_tenant_key_enabled_idx")
    expect(sql).toContain("gateway_mcp_tool_allowlist_kind_check")
    expect(sql).toContain("gateway_mcp_tool_allowlist_name_check")
    expect(sql).toContain('REFERENCES "integration_access_key"("id")')
    expect(sql).toContain('REFERENCES "tenant"("id")')
    expect(sql).not.toMatch(/jsonb|tool_args|prompt|completion|credential|secret/i)
    expect(rollback).toContain('DROP TABLE IF EXISTS "gateway_mcp_tool_allowlist"')
  })
})
