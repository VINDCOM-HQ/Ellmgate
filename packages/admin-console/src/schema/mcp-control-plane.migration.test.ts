import { afterAll, describe, expect, it, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { resolveMigrationsDir, runMigrations } from "../../scripts/run-migrations"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "../lib/server/pg-test-timeouts.test-fixture"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const controlPlanePath = join(migrationsDir, "0158_mcp_server_control_plane.sql")
const controlPlaneRollbackPath = join(migrationsDir, "rollback/0158_mcp_server_control_plane.down.sql")
const identityRepairPath = join(migrationsDir, "0159_mcp_server_identity_repair.sql")
const identityRepairRollbackPath = join(migrationsDir, "rollback/0159_mcp_server_identity_repair.down.sql")
const schemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-server.sql.ts")
const sharedSchemaPath = join(repoRoot, "packages/admin-console/src/schema/mcp-shared.sql.ts")

const controlPlane = () => readFileSync(controlPlanePath, "utf8")
const identityRepair = () => readFileSync(identityRepairPath, "utf8")

const ADDED_COLUMNS = [
  "slug",
  "original_name",
  "original_type",
  "archived_reason",
  "credential_mode",
  "previous_credential_mode",
  "credential_mode_changed_at",
  "credential_mode_changed_by",
  "oauth_client_id",
  "resource_indicator",
  "resource_indicator_source",
  "requested_scopes",
  "legacy_discovery_enabled",
  "allow_dcr",
  "approval_state",
  "approved_by",
  "approved_by_email",
  "approved_at",
  "suspended_reason",
  "health_status",
  "health_error_code",
  "health_checked_at",
  "health_latency_ms",
  "health_consecutive_failures",
  "connect_timeout_ms",
  "tool_call_timeout_ms",
  "annotation_trust",
  "capture_payloads",
  "user_token_max_cache_ms_override",
]

describe("0158 mcp_server control plane columns", () => {
  it("ships the migration, its rollback, and both schema files", () => {
    expect(existsSync(controlPlanePath)).toBe(true)
    expect(existsSync(controlPlaneRollbackPath)).toBe(true)
    expect(existsSync(schemaPath)).toBe(true)
    expect(existsSync(sharedSchemaPath)).toBe(true)
  })

  it("adds every control-plane column with IF NOT EXISTS so a partial apply recovers", () => {
    const sql = controlPlane()
    for (const column of ADDED_COLUMNS) {
      expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "${column}"`)
    }
  })

  it("adds no transport column, because stdio is decommissioned and there is only one transport", () => {
    const sql = controlPlane()
    expect(sql).not.toMatch(/"transport"/)
    expect(sql).not.toMatch(/streamable_http/)
  })

  it("adds no per-user credential column, because the token vault lives beside gateway user_credentials", () => {
    const sql = controlPlane()
    expect(sql).not.toMatch(/mcp_user_credential/)
    expect(sql).not.toMatch(/access_token|refresh_token/)
  })

  it("constrains credential_mode to the five settled modes", () => {
    const sql = controlPlane()
    expect(sql).toContain("mcp_server_credential_mode_check")
    for (const mode of ["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"]) {
      expect(sql).toContain(`'${mode}'`)
    }
    expect(sql).not.toContain("'client_credentials'")
    expect(sql).not.toContain("'per_user_header'")
    expect(sql).not.toContain("'token_exchange'")
  })

  it("constrains approval_state, health_status and annotation_trust", () => {
    const sql = controlPlane()
    expect(sql).toContain("mcp_server_approval_state_check")
    expect(sql).toContain("mcp_server_health_status_check")
    expect(sql).toContain("mcp_server_annotation_trust_check")
  })

  it("adds the composite tenant uniqueness that every child table's tenant-bound FK targets", () => {
    const sql = controlPlane()
    expect(sql).toContain("mcp_server_tenant_id_uniq")
    expect(sql).toMatch(/UNIQUE\s*\(\s*"tenant_id",\s*"id"\s*\)/)
  })

  it("guards every constraint on pg_constraint rather than dropping and re-adding it each boot", () => {
    const sql = controlPlane()
    expect(sql).toContain("FROM pg_constraint")
    expect(sql).not.toContain("DROP CONSTRAINT")
  })

  it("carries no DML at all", () => {
    const sql = controlPlane()
    expect(sql).not.toMatch(/\bUPDATE\s+"?mcp_server"?\b/i)
    expect(sql).not.toMatch(/\bINSERT\s+INTO\s+"?mcp_server"?\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  it("splits its statements so the guarded DO blocks execute as written", () => {
    expect(controlPlane()).toContain("--> statement-breakpoint")
  })

  it("rolls back every column it adds", () => {
    const rollback = readFileSync(controlPlaneRollbackPath, "utf8")
    for (const column of ADDED_COLUMNS) {
      expect(rollback).toContain(`DROP COLUMN IF EXISTS "${column}"`)
    }
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0158_mcp_server_control_plane'`)
  })
})

describe("0159 mcp_server identity repair", () => {
  it("ships the migration and its rollback", () => {
    expect(existsSync(identityRepairPath)).toBe(true)
    expect(existsSync(identityRepairRollbackPath)).toBe(true)
  })

  it("is marker-guarded so it cannot rename a server twice", () => {
    const sql = identityRepair()
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "__migration_marker"')
    expect(sql).toContain(`SELECT 1 FROM "__migration_marker" WHERE "marker" = '0159_mcp_server_identity_repair'`)
    expect(sql).toContain(`INSERT INTO "__migration_marker" ("marker") VALUES ('0159_mcp_server_identity_repair')`)
  })

  it("renames duplicate names and preserves the original, never deleting a row", () => {
    const sql = identityRepair()
    expect(sql).toContain('"original_name"')
    expect(sql).toContain("row_number() OVER")
    expect(sql).not.toMatch(/\bDELETE\s+FROM\s+"?mcp_server"?\b/i)
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
  })

  it("pins the slug charset so it can never contain an underscore", () => {
    const sql = identityRepair()
    expect(sql).toContain("mcp_server_slug_shape_check")
    expect(sql).toContain("^[a-z0-9][a-z0-9-]{0,63}$")
    expect(sql).not.toContain("[a-z0-9_-]")
  })

  it("derives a slug in the database when one is not supplied, so slug can be NOT NULL immediately", () => {
    const sql = identityRepair()
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "ellmgate_mcp_server_slug_default"()')
    expect(sql).toContain("BEFORE INSERT")
    expect(sql).toContain('ALTER COLUMN "slug" SET NOT NULL')
  })

  it("makes the slug immutable in the database, not by convention", () => {
    const sql = identityRepair()
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "ellmgate_mcp_server_slug_immutable"()')
    expect(sql).toContain("BEFORE UPDATE")
    expect(sql).toContain("RAISE EXCEPTION")
  })

  it("creates both unique identity indexes", () => {
    const sql = identityRepair()
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_tenant_name_uniq"')
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "mcp_server_tenant_slug_uniq"')
  })

  it("leaves the pre-existing non-unique name index alone", () => {
    const sql = identityRepair()
    expect(sql).not.toContain("DROP INDEX")
  })

  it("creates its triggers only when absent and never drops one", () => {
    const sql = identityRepair()
    expect(sql).toContain("FROM pg_trigger t")
    expect(sql).not.toContain("DROP TRIGGER")
  })

  it("rolls back the triggers, functions, indexes and marker it created", () => {
    const rollback = readFileSync(identityRepairRollbackPath, "utf8")
    expect(rollback).toContain("DROP TRIGGER IF EXISTS")
    expect(rollback).toContain('DROP FUNCTION IF EXISTS "ellmgate_mcp_server_slug_default"()')
    expect(rollback).toContain('DROP FUNCTION IF EXISTS "ellmgate_mcp_server_slug_immutable"()')
    expect(rollback).toContain('DROP INDEX IF EXISTS "mcp_server_tenant_slug_uniq"')
    expect(rollback).toContain(`DELETE FROM "__migration_marker" WHERE "marker" = '0159_mcp_server_identity_repair'`)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0159_mcp_server_identity_repair'`)
  })

  it("restores the original name on rollback, which is only possible because it was preserved", () => {
    const rollback = readFileSync(identityRepairRollbackPath, "utf8")
    expect(rollback).toMatch(/SET\s+"name"\s*=\s*"original_name"/)
  })
})

describe("mcp_server Drizzle schema", () => {
  const schema = () => readFileSync(schemaPath, "utf8")

  it("declares the slug and the control-plane columns", () => {
    const source = schema()
    expect(source).toContain('varchar("slug", { length: 64 })')
    expect(source).toContain('text("credential_mode")')
    expect(source).toContain('text("approval_state")')
    expect(source).toContain('text("health_status")')
  })

  it("defaults type to remote and declares no transport column", () => {
    const source = schema()
    expect(source).toContain('varchar("type", { length: 32 }).notNull().default("remote")')
    expect(source).not.toContain('"transport"')
  })

  it("keeps the pre-existing non-unique name index and adds the unique identity indexes", () => {
    const source = schema()
    expect(source).toContain('index("mcp_server_tenant_name_idx")')
    expect(source).toContain('uniqueIndex("mcp_server_tenant_name_uniq")')
    expect(source).toContain('uniqueIndex("mcp_server_tenant_slug_uniq")')
  })

  it("carries no comments, per ASVS V14.3.2", () => {
    const source = schema()
    expect(source).not.toMatch(/^\s*\/\//m)
    expect(source).not.toMatch(/\/\*/)
  })
})

const SCRATCH_DB = `admin_console_test_mcp_slug_${randomBytes(6).toString("hex")}`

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
  console.warn("[mcp-control-plane] skipped — needs a reachable Postgres and a DATABASE_URL naming a 'test' database")
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

const TENANT_ID = "44440000-0000-4000-8000-000000000001"

describe.skipIf(!available)("mcp_server slug identity — real Postgres", () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("derives a unique slug, keeps it underscore-free, and refuses to let it change", async () => {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }

    const sql = postgres(scratchUrl(), { max: 1 })
    try {
      await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(join(repoRoot, "packages/admin-console")),
        logPrefix: "[mcp-control-plane]",
      })

      await sql`
          INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
          VALUES (${TENANT_ID}, 'Slug', 'slug-tenant', ${TENANT_ID}, ${TENANT_ID}, ${await testAuditSigningKeyEnc()})
        `

      await sql`
          INSERT INTO "mcp_server" ("tenant_id", "name", "type", "url")
          VALUES (${TENANT_ID}, 'GitHub Copilot_MCP', 'remote', 'https://a.invalid/mcp')
        `
      await sql`
          INSERT INTO "mcp_server" ("tenant_id", "name", "type", "url", "slug")
          VALUES (${TENANT_ID}, 'GitHub Copilot MCP', 'remote', 'https://b.invalid/mcp', '')
        `

      const slugs = await sql`SELECT "name", "slug" FROM "mcp_server" WHERE "tenant_id" = ${TENANT_ID} ORDER BY "name"`
      expect(slugs).toHaveLength(2)
      for (const row of slugs) {
        expect(String(row.slug)).not.toContain("_")
        expect(String(row.slug)).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/)
      }
      expect(new Set(slugs.map((r) => r.slug)).size).toBe(2)

      let renameRejected = false
      try {
        await sql`UPDATE "mcp_server" SET "slug" = 'renamed' WHERE "tenant_id" = ${TENANT_ID}`
      } catch {
        renameRejected = true
      }
      expect(renameRejected).toBe(true)

      await sql`UPDATE "mcp_server" SET "name" = 'Display Only' WHERE "name" = 'GitHub Copilot MCP'`
      const afterRename = await sql`
          SELECT "slug" FROM "mcp_server" WHERE "tenant_id" = ${TENANT_ID} AND "name" = 'Display Only'
        `
      expect(afterRename).toHaveLength(1)

      let badSlugRejected = false
      try {
        await sql`
            INSERT INTO "mcp_server" ("tenant_id", "name", "type", "url", "slug")
            VALUES (${TENANT_ID}, 'bad', 'remote', 'https://c.invalid/mcp', 'has_underscore')
          `
      } catch {
        badSlugRejected = true
      }
      expect(badSlugRejected).toBe(true)
    } finally {
      await sql.end()
    }
  }, 600_000)
})
