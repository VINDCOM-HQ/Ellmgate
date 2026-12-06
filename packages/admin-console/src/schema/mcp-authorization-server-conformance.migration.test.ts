import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const NAME = "0251_mcp_authorization_server_drop_conformance"
const migrationPath = join(migrationsDir, `${NAME}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${NAME}.down.sql`)
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-authorization-server.sql.ts")

describe(`${NAME}`, () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("drops the conformance columns, because metadata naming another issuer is never stored", () => {
    const sql = readFileSync(migrationPath, "utf8")
    expect(sql).toContain('ALTER TABLE "mcp_authorization_server" DROP COLUMN IF EXISTS "discovery_conformant"')
    expect(sql).toContain('ALTER TABLE "mcp_authorization_server" DROP COLUMN IF EXISTS "discovery_error"')
  })

  it("restores both columns and forgets itself on rollback", () => {
    const sql = readFileSync(rollbackPath, "utf8")
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "discovery_conformant" boolean NOT NULL DEFAULT true')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "discovery_error" varchar(512)')
    expect(sql).toContain(`DELETE FROM "__migrations" WHERE "name" = '${NAME}'`)
  })

  it("leaves the Drizzle schema without the dropped columns", () => {
    const schema = readFileSync(schemaPath, "utf8")
    expect(schema).not.toContain("discovery_conformant")
    expect(schema).not.toContain("discovery_error")
  })
})
