import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0163_mcp_tool.sql")
const rollbackPath = join(migrationsDir, "rollback/0163_mcp_tool.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-tool.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0163 mcp_tool inventory", () => {
  it("ships the migration, its rollback and the schema file", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
  })

  it("creates the inventory table idempotently", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_tool"')
    expect(sql).toContain("mcp_tool_server_name_uniq")
  })

  it("stores the name, prose and both schemas", () => {
    const sql = migration()
    expect(sql).toContain('"tool_name" varchar(128) NOT NULL')
    expect(sql).toContain('"wire_name" varchar(200) NOT NULL')
    expect(sql).toContain('"title"')
    expect(sql).toContain('"description_raw"')
    expect(sql).toContain('"description_sanitised"')
    expect(sql).toContain('"input_schema" jsonb NOT NULL')
    expect(sql).toContain('"output_schema" jsonb')
  })

  it("stores all four annotation hints as nullable booleans, so absent is not false", () => {
    const sql = migration()
    for (const hint of ["read_only_hint", "destructive_hint", "idempotent_hint", "open_world_hint"]) {
      expect(sql).toContain(`"${hint}" boolean,`)
      expect(sql).not.toContain(`"${hint}" boolean NOT NULL`)
      expect(sql).not.toContain(`"${hint}" boolean DEFAULT`)
    }
  })

  it("stores two hashes so a reworded description does not block a tool the way a changed contract does", () => {
    const sql = migration()
    expect(sql).toContain('"definition_hash" varchar(64) NOT NULL')
    expect(sql).toContain('"description_hash" varchar(64) NOT NULL')
    expect(sql).toContain('"approved_definition_hash" varchar(64)')
    expect(sql).toContain('"previous_definition_hash" varchar(64)')
    expect(sql).toContain('"drift_detected_at"')
    expect(sql).toContain('"drift_kind"')
  })

  it("makes the wire-name uniqueness index case-insensitive, matching the gateway normaliser", () => {
    const sql = migration()
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "mcp_tool_tenant_wire_lower_uniq"')
    expect(sql).toMatch(/lower\("?wire_name"?\)/)
  })

  it("rejects non-ASCII tool names at the database, rather than sanitising them into a collision", () => {
    const sql = migration()
    expect(sql).toContain("mcp_tool_name_charset_check")
    expect(sql).toContain("^[A-Za-z0-9_.:-]{1,96}$")
  })

  it("pins the wire-name shape so the server half can never contain an underscore", () => {
    const sql = migration()
    expect(sql).toContain("mcp_tool_wire_lower_check")
    expect(sql).toContain("mcp_tool_wire_shape_check")
    expect(sql).toContain("^[a-z0-9][a-z0-9-]*__[a-z0-9]")
  })

  it("constrains the capability type and the approval state", () => {
    const sql = migration()
    expect(sql).toContain("mcp_tool_capability_type_check")
    expect(sql).toContain("mcp_tool_approval_state_check")
    for (const state of ["pending", "approved", "blocked", "drifted", "pending_description_review", "withdrawn"]) {
      expect(sql).toContain(`'${state}'`)
    }
  })

  it("binds every tool to its server by tenant as well as id, so a foreign-tenant tool is unreachable", () => {
    const sql = migration()
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_server_id"\s*\)/)
    expect(sql).toContain('REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE')
  })

  it("exposes a composite tenant uniqueness so a tool grant can be tenant-bound too", () => {
    const sql = migration()
    expect(sql).toContain("mcp_tool_tenant_id_uniq")
    expect(sql).toMatch(/UNIQUE\s*\(\s*"tenant_id",\s*"id"\s*\)/)
  })

  it("bumps the tenant policy revision only when a tool's approval state actually changes", () => {
    const sql = migration()
    expect(sql).toContain("mcp_tool_bump_tenant_policy_revision")
    expect(sql).toContain('AFTER UPDATE OF "approval_state"')
    expect(sql).toContain("OLD.approval_state IS DISTINCT FROM NEW.approval_state")
    expect(sql).not.toContain("AFTER INSERT OR UPDATE OR DELETE ON public.mcp_tool")
  })

  it("creates its trigger only when absent and never drops one", () => {
    const sql = migration()
    expect(sql).toContain("FROM pg_trigger t")
    expect(sql).not.toContain("DROP TRIGGER")
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_tool"?\b/i)
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_tool"?\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls the table and its trigger back", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain("DROP TRIGGER IF EXISTS")
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_tool"')
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0163_mcp_tool'`)
  })
})
