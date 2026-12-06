import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0164_mcp_grants.sql")
const rollbackPath = join(migrationsDir, "rollback/0164_mcp_grants.down.sql")
const serverGrantSchemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-server-grant.sql.ts")
const toolGrantSchemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-tool-grant.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")

const PRINCIPAL_COLUMNS = [
  "principal_user_id",
  "principal_role_id",
  "principal_department_id",
  "principal_agent_persona_id",
  "principal_integration_access_key_id",
]

describe("0164 mcp grants", () => {
  it("ships the migration, its rollback and both schema files", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(serverGrantSchemaPath)).toBe(true)
    expect(existsSync(toolGrantSchemaPath)).toBe(true)
  })

  it("creates both grant tables idempotently", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_server_grant"')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_tool_grant"')
  })

  it("gives every principal a typed FK that cascades, so a grant dies with its principal", () => {
    const sql = migration()
    for (const column of PRINCIPAL_COLUMNS) {
      expect(sql).toContain(`"${column}" uuid`)
    }
    expect(sql).toContain('REFERENCES "user"("id") ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES "role"("id") ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES "department"("id") ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES "agent_persona"("id") ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES "integration_access_key"("id") ON DELETE CASCADE')
  })

  it("uses no untyped scope_id, which is the orphan-and-rehire pattern being rejected", () => {
    const sql = migration()
    expect(sql).not.toContain("scope_id")
    expect(sql).not.toContain("principal_id")
  })

  it("permits exactly one populated principal column per row", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_grant_principal_count_check")
    expect(sql).toContain("mcp_tool_grant_principal_count_check")
    expect(sql).toContain(`CASE WHEN "principal_type" = 'tenant_default' THEN 0 ELSE 1 END`)
  })

  it("binds principal_type to the populated column, so a mislabelled grant is rejected at the database", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_grant_principal_type_check")
    expect(sql).toContain("mcp_tool_grant_principal_type_check")
    expect(sql).toMatch(/"principal_type"\s*=\s*'user'\s*AND\s*"principal_user_id"\s+IS\s+NOT\s+NULL/)
  })

  it("offers exactly two effects, so unspecified is not representable", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_grant_effect_check")
    expect(sql).toContain("mcp_tool_grant_effect_check")
    expect(sql).toMatch(/"effect"\s+IN\s*\(\s*'allow',\s*'deny'\s*\)/)
    expect(sql).not.toContain("'unspecified'")
    expect(sql).not.toContain("'inherit'")
  })

  it("has no tier precedence and no final-deny escape hatch, because the model is a flat union", () => {
    const sql = migration()
    expect(sql).not.toContain("deny_is_final")
    expect(sql).not.toContain("precedence")
    expect(sql).not.toContain("priority")
  })

  it("makes a disabled deny unrepresentable, so deny supremacy survives the enabled flag", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_grant_deny_always_enabled_check")
    expect(sql).toContain("mcp_tool_grant_deny_always_enabled_check")
    expect(sql).toMatch(/"effect"\s*=\s*'allow'\s*OR\s*"enabled"\s*=\s*true/)
  })

  it("pins every server-level grant to a catalogue it cannot outgrow", () => {
    const sql = migration()
    expect(sql).toContain('"pinned_catalogue_hash" varchar(64) NOT NULL')
    expect(sql).toContain('"pinned_catalogue_version" integer NOT NULL')
  })

  it("names a concrete inventory row for every tool grant, so no wildcard or free text is expressible", () => {
    const sql = migration()
    expect(sql).toContain('"mcp_tool_id" uuid NOT NULL')
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_tool_id"\s*\)/)
    expect(sql).toContain('REFERENCES "mcp_tool"("tenant_id", "id") ON DELETE CASCADE')
    expect(sql).not.toMatch(/"tool_name"\s+varchar/)
    expect(sql).not.toContain("'*'")
    expect(sql).not.toContain("LIKE '%*%'")
  })

  it("binds the server grant to its server by tenant as well as id", () => {
    const sql = migration()
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_server_id"\s*\)/)
    expect(sql).toContain('REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE')
  })

  it("keeps one grant per principal per resource", () => {
    const sql = migration()
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_grant_scope_uniq"')
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tool_grant_scope_uniq"')
    expect(sql).toContain("coalesce(")
  })

  it("indexes every principal column on both tables so a resolve never sequential-scans", () => {
    const sql = migration()
    for (const suffix of ["user", "role", "dept", "persona", "key"]) {
      expect(sql).toContain(`"mcp_server_grant_${suffix}_idx"`)
      expect(sql).toContain(`"mcp_tool_grant_${suffix}_idx"`)
    }
  })

  it("records who wrote the grant and why", () => {
    const sql = migration()
    expect(sql).toContain('"created_by"')
    expect(sql).toContain('"created_by_email"')
    expect(sql).toContain('"reason"')
    expect(sql).toContain(`"policy_version" text NOT NULL DEFAULT 'mcp-grant-v1'`)
  })

  it("bumps the tenant policy revision on every grant write, including a delete", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_grant_bump_tenant_policy_revision")
    expect(sql).toContain("mcp_tool_grant_bump_tenant_policy_revision")
    expect(sql).toContain("AFTER INSERT OR UPDATE OR DELETE")
  })

  it("creates its triggers only when absent and never drops one", () => {
    const sql = migration()
    expect(sql).toContain("FROM pg_trigger t")
    expect(sql).not.toContain("DROP TRIGGER")
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_(server|tool)_grant"?\b/i)
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls both tables and their triggers back", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain("DROP TRIGGER IF EXISTS")
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_tool_grant"')
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_server_grant"')
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0164_mcp_grants'`)
  })
})
