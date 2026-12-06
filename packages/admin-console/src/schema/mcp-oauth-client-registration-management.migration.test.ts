import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationName = "0177_mcp_oauth_client_registration_management"
const migrationPath = join(migrationsDir, `${migrationName}.sql`)
const rollbackPath = join(migrationsDir, "rollback", `${migrationName}.down.sql`)

const migration = () => readFileSync(migrationPath, "utf8")
const rollback = () => readFileSync(rollbackPath, "utf8")

describe("0177 mcp_oauth_client registration management", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
  })

  it("claims its number alone in the admin-console sequence", () => {
    const numbers = readdirSync(migrationsDir)
      .filter((entry) => entry.endsWith(".sql"))
      .map((entry) => entry.slice(0, 4))
    expect(numbers.filter((value) => value === "0177")).toHaveLength(1)
  })

  it("adds the RFC 7592 lifecycle columns, both nullable", () => {
    const sql = migration()
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "registration_access_token_enc" text;/)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "registration_client_uri" varchar\(2048\);/)
    expect(sql).not.toMatch(/registration_access_token_enc" text NOT NULL/)
    expect(sql).not.toMatch(/registration_client_uri" varchar\(2048\) NOT NULL/)
  })

  it("stores the token encrypted, following the client_secret_enc convention rather than in the clear", () => {
    const sql = migration()
    expect(sql).toContain("registration_access_token_enc")
    expect(sql).not.toMatch(/"registration_access_token"\s+(text|varchar)/)
  })

  it("requires the management URI to be https, since the console will call it", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_registration_client_uri_https_check")
    expect(sql).toMatch(/"registration_client_uri" IS NULL OR "registration_client_uri" ~ '\^https:\/\/'/)
  })

  it("refuses a stored token with no management URI to spend it at", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_registration_token_pairing_check")
    expect(sql).toMatch(/"registration_access_token_enc" IS NULL OR "registration_client_uri" IS NOT NULL/)
  })

  it("binds the lifecycle columns to the dcr mode that can actually use them", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_registration_management_mode_check")
    expect(sql).toMatch(/"registration_mode" = 'dcr'/)
  })

  it("is idempotent", () => {
    const sql = migration()
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS")
    expect(sql).toContain("IF NOT EXISTS")
    expect(sql).toContain("pg_constraint")
  })

  it("leaves the 0176 constraints, and every other constraint on the table, alone", () => {
    const sql = migration()
    for (const constraint of [
      "mcp_oauth_client_identity_present_check",
      "mcp_oauth_client_cimd_identity_check",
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

  it("rolls back the columns and its own tracking row", () => {
    const down = rollback()
    expect(down).toContain('DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_management_mode_check"')
    expect(down).toContain('DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_token_pairing_check"')
    expect(down).toContain('DROP CONSTRAINT IF EXISTS "mcp_oauth_client_registration_client_uri_https_check"')
    expect(down).toContain('DROP COLUMN IF EXISTS "registration_client_uri"')
    expect(down).toContain('DROP COLUMN IF EXISTS "registration_access_token_enc"')
    expect(down).toContain(`DELETE FROM "__migrations" WHERE "name" = '${migrationName}'`)
  })

  it("is mirrored by the Drizzle schema, so the ORM and the database agree", () => {
    const schema = readFileSync(join(repoRoot, "packages/admin-console/src/schema/mcp-oauth-client.sql.ts"), "utf8")
    expect(schema).toContain('registrationAccessTokenEnc: text("registration_access_token_enc")')
    expect(schema).toContain('registrationClientUri: varchar("registration_client_uri", { length: 2048 })')
    expect(schema).not.toMatch(/registrationAccessTokenEnc[^\n]*notNull\(\)/)
    expect(schema).not.toMatch(/registrationClientUri[^\n]*notNull\(\)/)
  })
})
