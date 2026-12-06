import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const MIGRATION = "0178_mcp_server_presence_is_approval"
const migrationPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${MIGRATION}.down.sql`)

const migration = () => readFileSync(migrationPath, "utf8")
const rollback = () => readFileSync(rollbackPath, "utf8")

describe("0178 mcp_server presence is approval", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("heals a server stranded out of reach, which is what repairs a broken deployment on upgrade", () => {
    const sql = migration()
    expect(sql).toContain('UPDATE "mcp_server"')
    expect(sql).toContain("\"approval_state\" = 'approved'")
    expect(sql).toContain("\"approval_state\" IN ('draft', 'pending_approval')")
  })

  it("never touches an archived row, which migration 0160 owns", () => {
    const sql = migration()
    const heal = sql.slice(sql.indexOf('UPDATE "mcp_server"'))
    expect(heal).toContain("\"approval_state\" <> 'archived'")
  })

  it("guards the data repair with a marker so it cannot fire twice", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '${MIGRATION}'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('${MIGRATION}')`)
  })

  it("retires pending_approval from the CHECK, and keeps the states that have a writer or a rollback", () => {
    const sql = migration()
    const constraint = sql.slice(sql.indexOf("mcp_server_approval_state_check"))
    expect(constraint).toContain("\"approval_state\" IN ('draft', 'approved', 'suspended', 'archived')")
  })

  it("only swaps the CHECK while the old one is still in place, so no boot leaves the table unconstrained", () => {
    const sql = migration()
    expect(sql).toContain("pg_get_constraintdef(oid) LIKE '%pending_approval%'")
    expect(sql).toContain('DROP CONSTRAINT "mcp_server_approval_state_check"')
  })

  it("heals every row even when the migration role is not the table owner", () => {
    const sql = migration()
    const heal = sql.slice(sql.indexOf('__migration_marker" WHERE "marker"'))
    expect(heal.indexOf("set_config('app.rls_bypass', 'true', true)")).toBeLessThan(heal.indexOf('UPDATE "mcp_server"'))
  })

  it("makes the column default a reachable state, so a writer that forgets cannot strand a server", () => {
    const sql = migration()
    expect(sql).toContain("ALTER COLUMN \"approval_state\" SET DEFAULT 'approved'")
  })

  it("rolls back the CHECK and the tracking rows, and says nothing about reversing the heal", () => {
    const sql = rollback()
    expect(sql).toContain("'draft', 'pending_approval', 'approved', 'suspended', 'archived'")
    expect(sql).toContain("ALTER COLUMN \"approval_state\" SET DEFAULT 'draft'")
    expect(sql).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '${MIGRATION}'`)
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${MIGRATION}'`)
    expect(sql).not.toContain("'draft' WHERE")
  })

  it("carries no comments, per the source-comment rule", () => {
    for (const sql of [migration(), rollback()]) {
      expect(sql).not.toContain("--\n")
      expect(
        sql.split("\n").filter((line) => line.trim().startsWith("--") && !line.includes("statement-breakpoint")),
      ).toEqual([])
    }
  })
})
