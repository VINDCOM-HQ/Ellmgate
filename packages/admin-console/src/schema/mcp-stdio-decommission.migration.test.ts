import { afterAll, describe, expect, it, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { isAlreadyExistsError, migrationRequiresPgvector, parseMigrationStatements } from "../../scripts/run-migrations"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const migrationPath = join(migrationsDir, "0160_mcp_server_stdio_decommission.sql")
const rollbackPath = join(migrationsDir, "rollback/0160_mcp_server_stdio_decommission.down.sql")
const preflightPath = join(repoRoot, "packages/admin-console/scripts/mcp-stdio-preflight.ts")

const migration = () => readFileSync(migrationPath, "utf8")

describe("0160 stdio decommission", () => {
  it("ships the migration, its rollback and the pre-flight report", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(existsSync(preflightPath)).toBe(true)
  })

  it("stdio_decommission_archives_and_never_deletes", () => {
    const sql = migration()
    expect(sql).toMatch(/UPDATE\s+"mcp_server"/)
    expect(sql).toContain(`"approval_state" = 'archived'`)
    expect(sql).toContain(`"enabled" = false`)
    expect(sql).toContain(`"archived_reason" = 'stdio_decommissioned'`)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
    expect(sql).not.toMatch(/\bTRUNCATE\b/i)
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
  })

  it("preserves the original name and the original type so an operator can recover both", () => {
    const sql = migration()
    expect(sql).toMatch(/"original_name"\s*=\s*coalesce\("original_name",\s*"name"\)/)
    expect(sql).toMatch(/"original_type"\s*=\s*coalesce\("original_type",\s*"type"\)/)
  })

  it("normalises the sse rows the two Rust planes already route to streamable HTTP", () => {
    const sql = migration()
    expect(sql).toContain("'sse'")
    expect(sql).toContain(`"type" = 'remote'`)
  })

  it("pins type to remote at the database, so a new local row is not representable", () => {
    const sql = migration()
    expect(sql).toContain("mcp_server_type_remote_check")
    expect(sql).toMatch(/CHECK\s*\(\s*"type"\s*=\s*'remote'\s*\)/)
    expect(sql).toContain(`ALTER COLUMN "type" SET DEFAULT 'remote'`)
  })

  it("backfills approval_state before it archives, so a live server is not demoted to draft", () => {
    const sql = migration()
    const approvalBackfill = sql.indexOf(`"approval_state" = CASE WHEN "enabled"`)
    const archive = sql.indexOf(`"approval_state" = 'archived'`)
    expect(approvalBackfill).toBeGreaterThan(-1)
    expect(archive).toBeGreaterThan(-1)
    expect(approvalBackfill).toBeLessThan(archive)
  })

  it("backfills credential_mode to tenant_shared only where secret material actually exists", () => {
    const sql = migration()
    expect(sql).toContain(`"credential_mode" = 'tenant_shared'`)
    expect(sql).toContain(`"secrets_enc" IS NOT NULL`)
    expect(sql).toContain(`"headers_enc" IS NOT NULL`)
    expect(sql).toContain(`"credential_mode" = 'none'`)
  })

  it("is marker-guarded, because every statement in it is DML", () => {
    const sql = migration()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '0160_mcp_server_stdio_decommission'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('0160_mcp_server_stdio_decommission')`)
  })

  it("guards the CHECK on pg_constraint rather than dropping and re-validating it every boot", () => {
    const sql = migration()
    expect(sql).toContain("FROM pg_constraint")
    expect(sql).not.toContain("DROP CONSTRAINT")
  })

  it("rolls back to the preserved original name and type and releases the CHECK", () => {
    const rollback = readFileSync(rollbackPath, "utf8")
    expect(rollback).toContain('DROP CONSTRAINT IF EXISTS "mcp_server_type_remote_check"')
    expect(rollback).toMatch(/SET\s+"type"\s*=\s*"original_type"/)
    expect(rollback).toMatch(/"name"\s*=\s*"original_name"/)
    expect(rollback).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '0160_mcp_server_stdio_decommission'`)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0160_mcp_server_stdio_decommission'`)
  })
})

const SCRATCH_DB = `admin_console_test_mcp_stdio_${randomBytes(6).toString("hex")}`

function baseDatabaseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function isDedicatedTestDatabase(): boolean {
  const parsed = baseDatabaseUrl()
  if (!parsed) return false
  return /test/i.test(parsed.pathname.replace(/^\//, ""))
}

function maintenanceUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = "/postgres"
  return parsed.toString()
}

function scratchUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${SCRATCH_DB}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin`SELECT 1`
      return true
    } finally {
      await admin.end()
    }
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && existsSync(migrationsDir) && (await serverReachable())

if (!available) {
  console.warn(
    "[mcp-stdio-decommission] skipped — needs a reachable Postgres and a DATABASE_URL naming a 'test' database",
  )
}

type Sql = ReturnType<typeof postgres>

async function applyMigrationRange(sql: Sql, from: string, to: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort()
  for (const file of files) {
    if (file < from || file > to) continue
    const content = await readFile(join(migrationsDir, file), "utf-8")
    if (migrationRequiresPgvector(content)) continue
    const statements = parseMigrationStatements(content)
    for (const statement of statements) {
      try {
        await sql.unsafe(statement)
      } catch (err) {
        if (isAlreadyExistsError(err)) continue
        throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

const TENANT_ID = "33330000-0000-4000-8000-000000000001"

describe.skipIf(!available)("0160 stdio decommission — real Postgres", () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  })

  test("stdio_decommission_archives_and_never_deletes (live schema)", async () => {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }

    const sql = postgres(scratchUrl(), { max: 1 })
    try {
      await applyMigrationRange(sql, "0000", "0159_mcp_server_identity_repair.sql")

      await sql`
          INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
          VALUES (${TENANT_ID}, 'Decommission', 'decommission', ${TENANT_ID}, ${TENANT_ID}, ${await testAuditSigningKeyEnc()})
        `
      await sql`
          INSERT INTO "mcp_server" ("tenant_id", "name", "type", "command", "args", "enabled")
          VALUES
            (${TENANT_ID}, 'postgresql', 'local', '["npx"]'::jsonb, '["-y","server-postgres"]'::jsonb, true),
            (${TENANT_ID}, 'playwright', 'local', '["npx"]'::jsonb, '[]'::jsonb, false)
        `
      await sql`
          INSERT INTO "mcp_server" ("tenant_id", "name", "type", "url", "enabled")
          VALUES
            (${TENANT_ID}, 'webflow', 'sse', 'https://mcp.webflow.com/sse', true),
            (${TENANT_ID}, 'github', 'remote', 'https://api.githubcopilot.com/mcp/', true)
        `

      const before = await sql`SELECT count(*)::int AS n FROM "mcp_server" WHERE "tenant_id" = ${TENANT_ID}`
      expect(before[0].n).toBe(4)

      await applyMigrationRange(sql, "0160_mcp_server_stdio_decommission.sql", "9999")

      const after = await sql`SELECT count(*)::int AS n FROM "mcp_server" WHERE "tenant_id" = ${TENANT_ID}`
      expect(after[0].n).toBe(4)

      const archived = await sql`
          SELECT "original_name", "original_type", "enabled", "approval_state", "archived_reason", "name", "type", "slug"
          FROM "mcp_server"
          WHERE "tenant_id" = ${TENANT_ID} AND "original_type" = 'local'
          ORDER BY "original_name"
        `
      expect(archived).toHaveLength(2)
      expect(archived.map((r) => r.original_name)).toEqual(["playwright", "postgresql"])
      for (const server of archived) {
        expect(server.enabled).toBe(false)
        expect(server.approval_state).toBe("archived")
        expect(server.archived_reason).toBe("stdio_decommissioned")
        expect(server.type).toBe("remote")
        expect(server.name).not.toBe(server.original_name)
        expect(server.slug).not.toBe("")
      }

      const promoted = await sql`
          SELECT "name", "type", "original_type", "approval_state", "enabled"
          FROM "mcp_server"
          WHERE "tenant_id" = ${TENANT_ID} AND "original_type" IS DISTINCT FROM 'local'
          ORDER BY "name"
        `
      expect(promoted.map((r) => r.name)).toEqual(["github", "webflow"])
      for (const server of promoted) {
        expect(server.type).toBe("remote")
        expect(server.approval_state).toBe("approved")
        expect(server.enabled).toBe(true)
      }

      let localInsertRejected = false
      try {
        await sql`
            INSERT INTO "mcp_server" ("tenant_id", "name", "type") VALUES (${TENANT_ID}, 'new-stdio', 'local')
          `
      } catch {
        localInsertRejected = true
      }
      expect(localInsertRejected).toBe(true)

      const { collectStdioPreflightRows } = await import("../../scripts/mcp-stdio-preflight")
      const rows = await collectStdioPreflightRows(sql)
      expect(rows.map((r) => r.originalName ?? r.name).sort()).toEqual(["playwright", "postgresql"])
      for (const entry of rows) {
        expect(entry.archived).toBe(true)
      }
    } finally {
      await sql.end()
    }
  }, 600_000)
})
