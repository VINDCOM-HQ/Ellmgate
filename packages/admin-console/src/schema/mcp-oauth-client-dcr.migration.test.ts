import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationName = "0176_mcp_oauth_client_dcr_identity"
const migrationPath = join(migrationsDir, `${migrationName}.sql`)
const rollbackPath = join(migrationsDir, "rollback", `${migrationName}.down.sql`)

const migration = () => readFileSync(migrationPath, "utf8")
const rollback = () => readFileSync(rollbackPath, "utf8")

describe("0176 mcp_oauth_client dcr identity", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("claims its number in the admin-console sequence alone", () => {
    const numbers = readdirSync(migrationsDir)
      .filter((entry) => entry.endsWith(".sql"))
      .map((entry) => entry.slice(0, 4))
    expect(numbers.filter((value) => value === "0176")).toHaveLength(1)
  })

  it("drops the constraint that made dynamic client registration unreachable", () => {
    const sql = migration()
    expect(sql).toContain('DROP CONSTRAINT "mcp_oauth_client_id_present_check"')
  })

  it("lets a dcr row hold an empty client id and nothing else", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_identity_present_check")
    expect(sql).toMatch(/"registration_mode"\s*=\s*'dcr'\s*OR\s*char_length\(trim\("client_id"\)\)\s*>\s*0/)
  })

  it("pins a cimd client id to its metadata document url, as the spec requires", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_cimd_identity_check")
    expect(sql).toMatch(/"registration_mode"\s*<>\s*'cimd'\s*OR\s*"client_id"\s*=\s*"cimd_document_url"/)
    expect(sql).toContain("NOT VALID")
  })

  it("is idempotent, so the boot migration pass can re-run it", () => {
    const sql = migration()
    expect(sql).toContain("IF EXISTS")
    expect(sql).toContain("IF NOT EXISTS")
    expect(sql).toContain("pg_constraint")
  })

  it("leaves every other constraint on the table alone", () => {
    const sql = migration()
    for (const constraint of [
      "mcp_oauth_client_registration_mode_check",
      "mcp_oauth_client_secret_required_check",
      "mcp_oauth_client_cimd_document_check",
      "mcp_oauth_client_issuer_https_check",
      "mcp_oauth_client_redirect_uri_check",
      "mcp_server_oauth_client_required_check",
      "mcp_server_oauth_client_fk",
    ]) {
      expect(sql).not.toContain(`DROP CONSTRAINT "${constraint}"`)
      expect(sql).not.toContain(`DROP CONSTRAINT IF EXISTS "${constraint}"`)
    }
  })

  it("carries no DML, so re-running it can never touch a row", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
  })

  it("rolls the constraint pair back and restores the original one without failing on a dcr row", () => {
    const down = rollback()
    expect(down).toContain('DROP CONSTRAINT IF EXISTS "mcp_oauth_client_identity_present_check"')
    expect(down).toContain('DROP CONSTRAINT IF EXISTS "mcp_oauth_client_cimd_identity_check"')
    expect(down).toContain("mcp_oauth_client_id_present_check")
    expect(down).toContain("NOT VALID")
    expect(down).toContain(`DELETE FROM "__migrations" WHERE "name" = '${migrationName}'`)
  })
})
