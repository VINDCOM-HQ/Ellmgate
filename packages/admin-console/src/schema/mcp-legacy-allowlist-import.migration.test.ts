import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0166_mcp_legacy_allowlist_import.sql")
const rollbackPath = join(migrationsDir, "rollback/0166_mcp_legacy_allowlist_import.down.sql")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0166 legacy allowlist import", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("is marker-guarded, so an admin who deletes an imported grant does not get it back on restart", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '0166_mcp_legacy_allowlist_import'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('0166_mcp_legacy_allowlist_import')`)
  })

  it("imports only mcp_tool rows, leaving function_tool rows, which do have an effect today, untouched", () => {
    const sql = migration()
    expect(sql).toContain(`"capability_kind" = 'mcp_tool'`)
    expect(sql).not.toContain(`'function_tool'`)
  })

  it("leaves the source table completely untouched", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bUPDATE\s+"?gateway_mcp_tool_allowlist"?\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\s+"?gateway_mcp_tool_allowlist"?\b/i)
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
  })

  it("resolves each legacy entry to a concrete inventory row rather than trusting its free text", () => {
    const sql = migration()
    expect(sql).toContain('JOIN "mcp_tool"')
    expect(sql).toMatch(/lower\([^)]*wire_name[^)]*\)/)
    expect(sql).toContain("ON CONFLICT DO NOTHING")
  })

  it("imports every legacy row as an integration-key principal, never as a human", () => {
    const sql = migration()
    expect(sql).toContain(`'integration_access_key'`)
    expect(sql).not.toContain(`'tenant_default'`)
    expect(sql).not.toContain(`'user'`)
  })

  it("imports a legacy deny as an enabled deny, because deny supremacy has no disabled form", () => {
    const sql = migration()
    expect(sql).toMatch(/CASE\s+WHEN\s+.*"is_allowed"/i)
    expect(sql).toContain(`'deny'`)
    expect(sql).toContain(`'allow'`)
  })

  it("blends nothing: it writes grants and never reads the two stores together", () => {
    const sql = migration()
    expect(sql).not.toMatch(/UNION/i)
  })

  it("rolls the imported rows back by their policy version marker", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DELETE FROM "mcp_tool_grant"')
    expect(rollback).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '0166_mcp_legacy_allowlist_import'`)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0166_mcp_legacy_allowlist_import'`)
  })
})
