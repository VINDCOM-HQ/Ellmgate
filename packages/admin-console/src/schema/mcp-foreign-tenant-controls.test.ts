import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { resolveMigrationsDir, runMigrations } from "../../scripts/run-migrations"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "../lib/server/pg-test-timeouts.test-fixture"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")

const TENANT_BOUND_MIGRATIONS = [
  "0162_mcp_server_discovery",
  "0163_mcp_tool",
  "0164_mcp_grants",
  "0165_mcp_server_connection",
]

describe("foreign-tenant negative controls — structural", () => {
  test("every MCP child table binds to its parent by tenant as well as id", () => {
    for (const name of TENANT_BOUND_MIGRATIONS) {
      const path = join(migrationsDir, `${name}.sql`)
      expect(existsSync(path)).toBe(true)
      const sql = readFileSync(path, "utf8")
      expect(sql).toMatch(/FOREIGN KEY\s*\(\s*"tenant_id",\s*"mcp_(server|tool)_id"\s*\)/)
    }
  })

  test("every MCP table cascades from tenant, so a tenant delete leaves no MCP residue", () => {
    for (const name of [...TENANT_BOUND_MIGRATIONS, "0161_mcp_oauth_client"]) {
      const sql = readFileSync(join(migrationsDir, `${name}.sql`), "utf8")
      expect(sql).toContain('REFERENCES "tenant"("id") ON DELETE CASCADE')
    }
  })
})

const SCRATCH_DB = `admin_console_test_mcp_tenant_${randomBytes(6).toString("hex")}`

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
    "[mcp-foreign-tenant-controls] skipped — needs a reachable Postgres and a DATABASE_URL naming a 'test' database",
  )
}

const HOME_TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const HOME_USER = "11110000-0000-4000-8000-0000000000a1"
const HOME_SERVER = "11110000-0000-4000-8000-0000000000b1"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b2"
const HOME_TOOL = "11110000-0000-4000-8000-0000000000c1"
const FOREIGN_TOOL = "22220000-0000-4000-8000-0000000000c2"

type Sql = ReturnType<typeof postgres>

async function seedTenant(sql: Sql, id: string, label: string): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${label}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
}

async function seedServer(sql: Sql, id: string, tenantId: string, slug: string): Promise<void> {
  await sql`
    INSERT INTO "mcp_server" ("id", "tenant_id", "name", "slug", "type", "url", "approval_state")
    VALUES (${id}, ${tenantId}, ${slug}, ${slug}, 'remote', ${`https://${slug}.invalid/mcp`}, 'approved')
  `
}

async function seedTool(sql: Sql, id: string, tenantId: string, serverId: string, slug: string): Promise<void> {
  await sql`
    INSERT INTO "mcp_tool" (
      "id", "tenant_id", "mcp_server_id", "tool_name", "wire_name",
      "definition_hash", "description_hash", "approval_state"
    )
    VALUES (
      ${id}, ${tenantId}, ${serverId}, 'create_issue', ${`${slug}__create_issue`},
      ${"a".repeat(64)}, ${"b".repeat(64)}, 'approved'
    )
  `
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)("foreign-tenant negative controls — real Postgres", () => {
  afterAll(async () => {
    if (!available) return
    await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("all four controls hold against a live schema", async () => {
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
        logPrefix: "[mcp-foreign-tenant-controls]",
      })

      await seedTenant(sql, HOME_TENANT, "home-tenant")
      await seedTenant(sql, FOREIGN_TENANT, "foreign-tenant")
      await sql`
          INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "auth_source")
          VALUES (${HOME_USER}, ${HOME_TENANT}, ${HOME_USER}, 'idp:home', 'home@ellmgate.invalid', 'Home', 'local')
        `
      await seedServer(sql, HOME_SERVER, HOME_TENANT, "home")
      await seedServer(sql, FOREIGN_SERVER, FOREIGN_TENANT, "foreign")
      await seedTool(sql, HOME_TOOL, HOME_TENANT, HOME_SERVER, "home")
      await seedTool(sql, FOREIGN_TOOL, FOREIGN_TENANT, FOREIGN_SERVER, "foreign")

      const foreignServers = await sql`
          SELECT "id" FROM "mcp_server" WHERE "tenant_id" = ${HOME_TENANT} AND "id" = ${FOREIGN_SERVER}
        `
      expect(foreignServers).toHaveLength(0)

      const foreignTools = await sql`
          SELECT "id" FROM "mcp_tool" WHERE "tenant_id" = ${HOME_TENANT} AND "id" = ${FOREIGN_TOOL}
        `
      expect(foreignTools).toHaveLength(0)

      let crossTenantToolRejected = false
      try {
        await sql`
            INSERT INTO "mcp_tool" (
              "id", "tenant_id", "mcp_server_id", "tool_name", "wire_name",
              "definition_hash", "description_hash"
            )
            VALUES (
              ${randomUUID()}, ${HOME_TENANT}, ${FOREIGN_SERVER}, 'steal', 'home__steal',
              ${"c".repeat(64)}, ${"d".repeat(64)}
            )
          `
      } catch {
        crossTenantToolRejected = true
      }
      expect(crossTenantToolRejected).toBe(true)

      let crossTenantServerGrantRejected = false
      try {
        await sql`
            INSERT INTO "mcp_server_grant" (
              "id", "tenant_id", "mcp_server_id", "principal_type", "principal_user_id",
              "effect", "pinned_catalogue_hash", "pinned_catalogue_version"
            )
            VALUES (
              ${randomUUID()}, ${HOME_TENANT}, ${FOREIGN_SERVER}, 'user', ${HOME_USER},
              'allow', ${"e".repeat(64)}, 1
            )
          `
      } catch {
        crossTenantServerGrantRejected = true
      }
      expect(crossTenantServerGrantRejected).toBe(true)

      let crossTenantToolGrantRejected = false
      try {
        await sql`
            INSERT INTO "mcp_tool_grant" (
              "id", "tenant_id", "mcp_tool_id", "principal_type", "principal_user_id", "effect"
            )
            VALUES (${randomUUID()}, ${HOME_TENANT}, ${FOREIGN_TOOL}, 'user', ${HOME_USER}, 'allow')
          `
      } catch {
        crossTenantToolGrantRejected = true
      }
      expect(crossTenantToolGrantRejected).toBe(true)

      await sql`
          INSERT INTO "mcp_tool_grant" (
            "id", "tenant_id", "mcp_tool_id", "principal_type", "principal_user_id", "effect"
          )
          VALUES (${randomUUID()}, ${HOME_TENANT}, ${HOME_TOOL}, 'user', ${HOME_USER}, 'allow')
        `

      const resolved = await sql`
          SELECT g."id"
          FROM "mcp_tool_grant" g
          JOIN "mcp_tool" t ON t."tenant_id" = g."tenant_id" AND t."id" = g."mcp_tool_id"
          WHERE g."tenant_id" = ${FOREIGN_TENANT}
        `
      expect(resolved).toHaveLength(0)

      await sql`DELETE FROM "tenant" WHERE "id" = ${FOREIGN_TENANT}`

      const survivingHomeTools = await sql`
          SELECT "id" FROM "mcp_tool" WHERE "tenant_id" = ${HOME_TENANT}
        `
      expect(survivingHomeTools).toHaveLength(1)

      const survivingForeignTools = await sql`SELECT "id" FROM "mcp_tool" WHERE "tenant_id" = ${FOREIGN_TENANT}`
      expect(survivingForeignTools).toHaveLength(0)
    } finally {
      await sql.end()
    }
  }, 600_000)
})
