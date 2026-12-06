import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0180_mcp_discovery_auto_refresh.sql")
const rollbackPath = join(migrationsDir, "rollback/0180_mcp_discovery_auto_refresh.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-server-discovery.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")
const rollback = () => readFileSync(rollbackPath, "utf8")
const schema = () => readFileSync(schemaPath, "utf8")

describe("0180 mcp discovery auto refresh", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("takes the next free number alone", () => {
    const numbers = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .map((name) => name.slice(0, 4))
    expect(numbers.filter((number) => number === "0180")).toEqual(["0180"])
    expect(numbers).toContain("0179")
  })

  it("adds the backoff state the scheduler needs, idempotently", () => {
    const sql = migration()
    expect(sql).toContain(
      'ALTER TABLE "mcp_server_discovery" ADD COLUMN IF NOT EXISTS "consecutive_failure_count" integer NOT NULL DEFAULT 0',
    )
    expect(sql).toContain('ALTER TABLE "mcp_server_discovery" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamptz')
  })

  it("leaves the next attempt null on existing rows, so a server configured before this migration is swept at once", () => {
    const sql = migration()
    expect(sql).not.toMatch(/"next_attempt_at"\s+timestamptz\s+NOT NULL/)
    expect(sql).not.toMatch(/UPDATE "mcp_server_discovery"\s+SET "next_attempt_at"/)
  })

  it("indexes the due predicate the sweep runs every minute", () => {
    const sql = migration()
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS "mcp_server_discovery_next_attempt_idx"')
    expect(sql).toContain('"mcp_server_discovery" ("next_attempt_at")')
  })

  it("refuses a negative failure count", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_discovery_failure_count_check")
    expect(sql).toMatch(/"consecutive_failure_count"\s*>=\s*0/)
  })

  it("touches no other table, so a scheduling column cannot move policy", () => {
    const sql = migration()
    const altered = [...sql.matchAll(/ALTER TABLE "(\w+)"/g)].map((match) => match[1])
    expect(new Set(altered)).toEqual(new Set(["mcp_server_discovery"]))
    expect(sql).not.toContain("mcp_tool")
    expect(sql).not.toContain("mcp_server_grant")
    expect(sql).not.toContain("mcp_tool_grant")
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bINSERT INTO "mcp_/)
    expect(sql).not.toMatch(/\bUPDATE "mcp_/)
    expect(sql).not.toMatch(/\bDELETE FROM "mcp_/)
  })

  it("is not a policy change, so it bumps no policy revision", () => {
    expect(migration()).not.toContain("bump_tenant_policy_revision")
  })

  it("rolls back both columns and the index", () => {
    const sql = rollback()
    expect(sql).toContain('DROP INDEX IF EXISTS "mcp_server_discovery_next_attempt_idx"')
    expect(sql).toContain('DROP COLUMN IF EXISTS "consecutive_failure_count"')
    expect(sql).toContain('DROP COLUMN IF EXISTS "next_attempt_at"')
    expect(sql).toContain('DELETE FROM "__migrations" WHERE "name" = \'0180_mcp_discovery_auto_refresh\'')
  })

  it("declares both columns on the Drizzle table so the store can write them", () => {
    const source = schema()
    expect(source).toContain('consecutiveFailureCount: integer("consecutive_failure_count")')
    expect(source).toContain('nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })')
    expect(source).toContain("mcp_server_discovery_next_attempt_idx")
  })
})
