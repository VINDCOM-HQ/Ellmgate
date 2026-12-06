import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0162_mcp_server_discovery.sql")
const rollbackPath = join(migrationsDir, "rollback/0162_mcp_server_discovery.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-server-discovery.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0162 mcp_server_discovery", () => {
  it("ships the migration, its rollback and the schema file", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
  })

  it("creates one discovery row per server, idempotently", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_server_discovery"')
    expect(sql).toContain("mcp_server_discovery_server_uniq")
  })

  it("caches the upstream self-description", () => {
    const sql = migration()
    expect(sql).toContain('"protocol_version"')
    expect(sql).toContain('"server_name"')
    expect(sql).toContain('"server_version"')
    expect(sql).toContain('"server_title"')
    expect(sql).toContain('"server_instructions"')
    expect(sql).toContain('"capability_flags"')
  })

  it("carries the sync status, its provenance and its error", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_discovery_status_check")
    for (const status of ["pending", "synced", "error", "awaiting_credential"]) {
      expect(sql).toContain(`'${status}'`)
    }
    expect(sql).toContain('"last_synced_at"')
    expect(sql).toContain('"last_attempted_at"')
    expect(sql).toContain('"sync_error"')
    expect(sql).toContain('"observed_by_user_id"')
  })

  it("carries the rollup counts the server list renders without a second query", () => {
    const sql = migration()
    for (const column of [
      "tool_count",
      "approved_tool_count",
      "blocked_tool_count",
      "pending_tool_count",
      "drifted_tool_count",
    ]) {
      expect(sql).toContain(`"${column}" integer NOT NULL DEFAULT 0`)
    }
  })

  it("holds the catalogue hash and version here, not on mcp_server, so a probe cannot bump the config ETag", () => {
    const sql = migration()
    expect(sql).toContain('"catalogue_hash" varchar(64)')
    expect(sql).toContain('"catalogue_version" integer NOT NULL DEFAULT 0')
    expect(sql).not.toMatch(/ALTER TABLE "mcp_server"/)
  })

  it("binds the discovery row to its server by tenant as well as id", () => {
    const sql = migration()
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_server_id"\s*\)/)
    expect(sql).toContain('REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE')
  })

  it("gets no policy revision trigger, because a discovery probe is not a policy change", () => {
    const sql = migration()
    expect(sql).not.toContain("bump_tenant_policy_revision")
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls the table back", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_server_discovery"')
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0162_mcp_server_discovery'`)
  })
})
