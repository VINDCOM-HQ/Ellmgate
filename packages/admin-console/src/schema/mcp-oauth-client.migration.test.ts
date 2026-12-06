import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0161_mcp_oauth_client.sql")
const rollbackPath = join(migrationsDir, "rollback/0161_mcp_oauth_client.down.sql")
const clientSchemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-oauth-client.sql.ts")
const asSchemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-authorization-server.sql.ts")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0161 mcp_oauth_client and mcp_authorization_server", () => {
  it("ships the migration, its rollback and both schema files", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(clientSchemaPath)).toBe(true)
    expect(existsSync(asSchemaPath)).toBe(true)
  })

  it("creates both tables idempotently with tenant cascade", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_oauth_client"')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "mcp_authorization_server"')
    expect(sql.match(/REFERENCES "tenant"\("id"\) ON DELETE CASCADE/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it("makes the hand-registered pasted client the default and the always-available path", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_registration_mode_check")
    expect(sql).toContain("'pre_registered'")
    expect(sql).toContain("'cimd'")
    expect(sql).toContain("'dcr'")
    expect(sql).toContain(`"registration_mode" text NOT NULL DEFAULT 'pre_registered'`)
    expect(sql).toContain(`"client_id" varchar(2048) NOT NULL`)
  })

  it("requires a client secret for every confidential client, which Slack and Salesforce mandate", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_secret_required_check")
    expect(sql).toMatch(/"token_endpoint_auth_method"\s*=\s*'none'\s*OR\s*"client_secret_enc"\s+IS\s+NOT\s+NULL/)
  })

  it("makes a CIMD client without a hosted document URL unrepresentable", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_cimd_document_check")
    expect(sql).toMatch(/"registration_mode"\s*<>\s*'cimd'\s*OR\s*"cimd_document_url"\s+IS\s+NOT\s+NULL/)
  })

  it("stores the client secret only in an encrypted column and never in plaintext", () => {
    const sql = migration()
    expect(sql).toContain('"client_secret_enc" text')
    expect(sql).not.toMatch(/"client_secret"\s+(varchar|text)/)
    expect(sql).not.toMatch(/plaintext|secret_plain/i)
  })

  it("requires the redirect URI to be https, or loopback for a development gateway", () => {
    const sql = migration()
    expect(sql).toContain("mcp_oauth_client_redirect_uri_check")
    expect(sql).toContain("^https://")
  })

  it("records whether the authorisation server advertises the RFC 9207 iss parameter", () => {
    const sql = migration()
    expect(sql).toContain('"issuer_parameter_supported" boolean NOT NULL DEFAULT false')
  })

  it("records CIMD and ID-JAG support, which is what selects the EMA path", () => {
    const sql = migration()
    expect(sql).toContain('"cimd_supported" boolean NOT NULL DEFAULT false')
    expect(sql).toContain('"id_jag_profile_supported" boolean NOT NULL DEFAULT false')
  })

  it("records the discovery provenance and conformance so a non-conformant issuer is labelled, not hidden", () => {
    const sql = migration()
    expect(sql).toContain('"discovery_source" varchar(48) NOT NULL')
    expect(sql).toContain('"pinned_origin" varchar(512) NOT NULL')
    expect(sql).toContain('"discovery_conformant" boolean NOT NULL DEFAULT true')
    expect(sql).toContain('"metadata_hash" varchar(64) NOT NULL')
  })

  it("binds mcp_server to its OAuth client by tenant as well as id, so a cross-tenant link is impossible", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_oauth_client_fk")
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"oauth_client_id"\s*\)/)
    expect(sql).toContain("ON DELETE RESTRICT")
  })

  it("requires an OAuth client whenever the server runs per-user OAuth", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_oauth_client_required_check")
    expect(sql).toMatch(/"credential_mode"\s*<>\s*'per_user_oauth'\s*OR\s*"oauth_client_id"\s+IS\s+NOT\s+NULL/)
  })

  it("adds no stdio credential constraint, because there is no stdio left to constrain", () => {
    const sql = migration()
    expect(sql).not.toContain("mcp_server_stdio_credential_check")
    expect(sql).not.toMatch(/stdio/i)
  })

  it("carries no DML", () => {
    const sql = migration()
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("rolls both tables and the mcp_server constraints back", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DROP CONSTRAINT IF EXISTS "mcp_server_oauth_client_fk"')
    expect(rollback).toContain('DROP CONSTRAINT IF EXISTS "mcp_server_oauth_client_required_check"')
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_authorization_server"')
    expect(rollback).toContain('DROP TABLE IF EXISTS "mcp_oauth_client"')
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0161_mcp_oauth_client'`)
  })
})
