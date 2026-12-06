import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationPath = join(repoRoot, "packages/admin-console/migrations/0157_tenant_policy_revision.sql")
const rollbackPath = join(repoRoot, "packages/admin-console/migrations/rollback/0157_tenant_policy_revision.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/tenant.sql.ts")

const POLICY_BEARING_TABLES = [
  "policy",
  "role",
  "role_subject_assignment",
  "tool_permission",
  "mcp_server",
  "gateway_mcp_tool_allowlist",
]

describe("0157 tenant policy revision migration", () => {
  it("ships the migration, its rollback, and the Drizzle column", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(readFileSync(schemaPath, "utf8")).toContain('bigint("policy_revision", { mode: "number" })')
  })

  it("adds the column and the bump function, and triggers every policy-bearing table", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "policy_revision" bigint')
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "ellmgate_bump_tenant_policy_revision"()')
    expect(sql).toContain("AFTER INSERT OR UPDATE OR DELETE")
    for (const table of POLICY_BEARING_TABLES) {
      expect(sql).toContain(`'${table}'`)
    }
  })

  it("bumps on DELETE, which is the case max(updated_at) cannot observe", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain("IF TG_OP = 'DELETE' THEN")
    expect(sql).toContain('UPDATE "tenant" SET "policy_revision" = "policy_revision" + 1 WHERE "id" = OLD."tenant_id"')
  })

  it("is marker-guarded so it cannot act twice", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '0157_tenant_policy_revision'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('0157_tenant_policy_revision')`)
  })

  it("guards every object creation individually, so a partial apply still recovers", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION")
    expect(sql).toContain("FROM pg_trigger t")
    expect(sql).toContain("to_regclass('public.' || quote_ident(target_table)) IS NULL")
  })

  it("never re-creates a trigger it already created", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).not.toContain("DROP TRIGGER")
  })

  it("carries no DML that could apply twice", () => {
    const sql = readFileSync(migrationPath, "utf8")
    const bodyOutsideTheTriggerFunction = sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION"))
    expect(bodyOutsideTheTriggerFunction).not.toMatch(/\bUPDATE\s+"?tenant"?\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls back every object it creates", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain("DROP TRIGGER IF EXISTS")
    expect(rollback).toContain('DROP FUNCTION IF EXISTS "ellmgate_bump_tenant_policy_revision"()')
    expect(rollback).toContain('ALTER TABLE "tenant" DROP COLUMN IF EXISTS "policy_revision"')
    expect(rollback).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '0157_tenant_policy_revision'`)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0157_tenant_policy_revision'`)
  })
})
