import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const MIGRATION = "0179_mcp_presence_is_approval_grants"
const migrationPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${MIGRATION}.down.sql`)

const migration = () => readFileSync(migrationPath, "utf8")
const rollback = () => readFileSync(rollbackPath, "utf8")

describe("0179 presence is approval at the tool and grant layers", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("takes the next free number alone", () => {
    const numbers = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .map((name) => name.slice(0, 4))
    expect(numbers.filter((number) => number === "0179")).toEqual(["0179"])
    expect(numbers).toContain("0178")
  })

  it("heals a tool stranded at pending, and pins it to the definition it was healed at", () => {
    const sql = migration()
    const heal = sql.slice(sql.indexOf('UPDATE "mcp_tool"'), sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(heal).toContain("\"approval_state\" = 'approved'")
    expect(heal).toContain('"approved_definition_hash" = "definition_hash"')
    expect(heal).toContain("\"approval_state\" = 'pending'")
    expect(heal).toContain('"approved_definition_hash" IS NULL')
  })

  it("never heals a drifted or description-review tool, because drift is not approval", () => {
    const sql = migration()
    const heal = sql.slice(sql.indexOf('UPDATE "mcp_tool"'), sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(heal).not.toContain("'drifted'")
    expect(heal).not.toContain("'pending_description_review'")
    expect(heal).not.toContain("'blocked'")
  })

  it("seeds a real tenant_default allow row rather than hiding the rule in application code", () => {
    const sql = migration()
    const seed = sql.slice(sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(seed).toContain("'tenant_default'")
    expect(seed).toContain("'allow'")
    expect(seed).not.toContain("'deny'")
  })

  it("pins the seeded grant at least as far as the newest tool already discovered", () => {
    const sql = migration()
    const seed = sql.slice(sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(seed).toContain('GREATEST(coalesce(d."catalogue_version", 0), coalesce(t."max_first_seen", 0))')
    expect(seed).toContain("d.\"catalogue_hash\" ~ '^[a-f0-9]{64}$'")
    expect(seed).toContain("repeat('0', 64)")
  })

  it("never overwrites an administrator's own tenant_default decision", () => {
    const sql = migration()
    const seed = sql.slice(sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(seed).toContain("NOT EXISTS (")
    expect(seed).toContain("g.\"principal_type\" = 'tenant_default'")
  })

  it("never revives an archived server", () => {
    const sql = migration()
    const seed = sql.slice(sql.indexOf('INSERT INTO "mcp_server_grant"'))
    expect(seed).toContain("s.\"approval_state\" <> 'archived'")
  })

  it("binds every child row to its parent by tenant as well as id", () => {
    const sql = migration()
    expect(sql).toContain('d."tenant_id" = s."tenant_id"')
    expect(sql).toContain('mt."tenant_id" = s."tenant_id"')
    expect(sql).toContain('g."tenant_id" = s."tenant_id"')
  })

  it("guards the data repair with a marker so it cannot fire twice", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '${MIGRATION}'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('${MIGRATION}')`)
  })

  it("heals every row even when the migration role is not the table owner", () => {
    const sql = migration()
    const body = sql.slice(sql.indexOf('__migration_marker" WHERE "marker"'))
    expect(body.indexOf("set_config('app.rls_bypass', 'true', true)")).toBeLessThan(body.indexOf('UPDATE "mcp_tool"'))
  })

  it("changes no schema, so a rollback has no structure to restore", () => {
    const sql = migration()
    expect(sql).not.toContain("ALTER TABLE")
    expect(sql).not.toContain("DROP CONSTRAINT")
    expect(sql).not.toContain("ALTER COLUMN")
  })

  it("rolls back so the migration re-applies cleanly, and deliberately leaves the heal in place", () => {
    const sql = rollback()
    expect(sql).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '${MIGRATION}'`)
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${MIGRATION}'`)
    expect(sql).not.toContain('DELETE FROM "mcp_server_grant"')
    expect(sql).not.toContain('UPDATE "mcp_tool"')
  })
})
