import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0165_mcp_server_connection.sql")
const rollbackPath = join(migrationsDir, "rollback/0165_mcp_server_connection.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-server-connection.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0165 mcp_server_connection", () => {
  it("ships the migration, its rollback and the schema file", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
  })

  it("creates the table idempotently", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_server_connection"')
  })

  it("keys a live session on the process instance, so one human on two clients has two rows", () => {
    const sql = migration()
    expect(sql).toContain('"instance_id" varchar(64) NOT NULL')
    expect(sql).toContain('"plane" varchar(16) NOT NULL')
    expect(sql).toContain("mcp_server_connection_instance_uniq")
  })

  it("separates the disconnect request from the observed disconnect, which is what bounds revocation latency", () => {
    const sql = migration()
    expect(sql).toContain('"disconnect_requested_at"')
    expect(sql).toContain('"disconnect_reason"')
    expect(sql).toContain('"disconnected_at"')
    expect(sql).toContain('"last_seen_at"')
  })

  it("indexes the live set, the sweep and the per-user revocation path", () => {
    const sql = migration()
    expect(sql).toContain('"mcp_server_connection_live_idx"')
    expect(sql).toContain('"mcp_server_connection_sweep_idx"')
    expect(sql).toContain('"mcp_server_connection_user_idx"')
    expect(sql).toMatch(/WHERE\s+"disconnected_at"\s+IS\s+NULL/)
  })

  it("constrains the health status to the shared vocabulary", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_connection_health_status_check")
    for (const status of ["connecting", "connected", "needs_auth", "credential_error", "failed"]) {
      expect(sql).toContain(`'${status}'`)
    }
  })

  it("binds the connection to its server by tenant as well as id", () => {
    const sql = migration()
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_server_id"\s*\)/)
    expect(sql).toContain('REFERENCES "mcp_server"("tenant_id", "id") ON DELETE CASCADE')
  })

  it("stores no credential material", () => {
    const sql = migration()
    expect(sql).not.toMatch(/token|secret|credential_enc|password/i)
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls the table back", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_server_connection"')
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0165_mcp_server_connection'`)
  })
})
