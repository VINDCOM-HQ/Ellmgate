import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const scratchDatabase = `admin_console_test_mcp_rls_${randomBytes(6).toString("hex")}`
const testRole = `mcp_rls_test_${randomBytes(6).toString("hex")}`
const testPassword = randomBytes(18).toString("hex")
const homeTenant = "33330000-0000-4000-8000-000000000011"
const foreignTenant = "44440000-0000-4000-8000-000000000012"

const MCP_TABLES = [
  "mcp_server",
  "mcp_oauth_client",
  "mcp_authorization_server",
  "mcp_server_discovery",
  "mcp_server_connection",
  "mcp_tool",
  "mcp_server_grant",
  "mcp_tool_grant",
  "mcp_tool_call_capture",
] as const

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function maintenanceUrl(): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = "/postgres"
  return url.toString()
}

function scratchUrl(role?: { username: string; password: string }): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${scratchDatabase}`
  if (role) {
    url.username = role.username
    url.password = role.password
  }
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!configuredUrl() || !/test/i.test(configuredUrl()!.pathname)) return false
  const sql = postgres(maintenanceUrl(), { max: 1 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end({ timeout: 5 })
  }
}

const available = existsSync(migrationsDir) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_MCP_RLS_TEST === "1") {
  throw new Error("Required MCP RLS PostgreSQL proof cannot run: configure a reachable test DATABASE_URL")
}

if (!available) {
  console.warn("[mcp-tenant-isolation.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function cleanup(): Promise<void> {
  if (!available) return
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS "${testRole}"`)
  } finally {
    await admin.end({ timeout: 5 })
  }
}

async function refusalMessage(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return "the database accepted a write it should have refused"
}

describe.skipIf(!available)("MCP tenant isolation — real Postgres, non-superuser role", () => {
  afterAll(cleanup, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("a non-superuser role sees only its own tenant's MCP rows, credential ciphertext included", async () => {
    const maintenance = postgres(maintenanceUrl(), { max: 1 })
    try {
      await maintenance.unsafe(
        `CREATE ROLE "${testRole}" LOGIN PASSWORD '${testPassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`,
      )
      await maintenance.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await maintenance.end({ timeout: 5 })
    }

    const { runMigrations, resolveMigrationsDir } = await import("../../scripts/run-migrations")
    const migrationOptions = {
      migrationsDir: resolveMigrationsDir(join(repoRoot, "packages/admin-console")),
      logPrefix: "[mcp-rls]",
    }
    const migrator = postgres(scratchUrl(), { max: 1 })
    await runMigrations(migrator, migrationOptions)
    await runMigrations(migrator, migrationOptions)
    await migrator.end({ timeout: 5 })

    const owner = postgres(scratchUrl(), { max: 1 })

    for (const name of ["0174_mcp_tenant_shared_credential", "0175_mcp_tenant_isolation_rls"]) {
      const applied = await owner`SELECT name FROM __migrations WHERE name = ${name}`
      expect(applied).toHaveLength(1)
    }

    const rlsState = await owner`
      SELECT c.relname::text AS relname, c.relrowsecurity AS enabled
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${MCP_TABLES as unknown as string[]})
      ORDER BY c.relname
    `
    expect(rlsState.map((row) => String(row.relname))).toEqual([...MCP_TABLES].sort())
    for (const row of rlsState) expect(row.enabled).toBe(true)

    const policyNames = async (): Promise<string[]> => {
      const rows = await owner`
        SELECT polname::text AS polname FROM pg_policy WHERE polname LIKE 'mcp%tenant_isolation' ORDER BY polname
      `
      return rows.map((row) => String(row.polname))
    }
    expect(await policyNames()).toEqual([...MCP_TABLES].map((table) => `${table}_tenant_isolation`).sort())

    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      await tx`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES
          (${homeTenant}, 'Home', 'mcp-rls-home', ${homeTenant}, ${homeTenant}, ${await testAuditSigningKeyEnc()}),
          (${foreignTenant}, 'Foreign control', 'mcp-rls-foreign', ${foreignTenant}, ${foreignTenant}, ${await testAuditSigningKeyEnc()})
      `
      await tx`
        INSERT INTO "mcp_server" ("id", "tenant_id", "name", "slug", "url", "credential_mode", "tenant_credential_enc")
        VALUES (
          ${randomUUID()}, ${foreignTenant}, 'foreign-server', 'foreign-server',
          'https://foreign.example.invalid/mcp', 'tenant_shared', 'enc:foreign-credential-ciphertext'
        )
      `
    })

    await owner.unsafe(`GRANT USAGE ON SCHEMA public TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, UPDATE ON "tenant" TO "${testRole}"`)
    for (const table of MCP_TABLES) {
      await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "${table}" TO "${testRole}"`)
    }

    const ownerOf = await owner`
      SELECT pg_get_userbyid(c.relowner)::text AS owner
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'mcp_server'
    `

    expect(
      await refusalMessage(
        () => owner`
          INSERT INTO "mcp_server" ("tenant_id", "name", "slug", "url", "credential_mode", "tenant_credential_enc")
          VALUES (
            ${homeTenant}, 'mismatched', 'mismatched', 'https://mismatch.example.invalid/mcp',
            'none', 'enc:should-be-refused'
          )
        `,
      ),
    ).toContain("mcp_server_tenant_credential_mode_check")

    expect(
      await refusalMessage(
        () => owner`
          INSERT INTO "mcp_server" ("tenant_id", "name", "slug", "url", "headers")
          VALUES (
            ${homeTenant}, 'plaintext-header', 'plaintext-header', 'https://plain.example.invalid/mcp',
            ${owner.json({ Authorization: "Bearer plaintext-should-be-refused" })}
          )
        `,
      ),
    ).toContain('column "headers" of relation "mcp_server" does not exist')

    await owner.end({ timeout: 5 })

    const scoped = postgres(scratchUrl({ username: testRole, password: testPassword }), { max: 1 })

    const roleAttributes = await scoped`
      SELECT rolsuper AS superuser, rolbypassrls AS bypassrls, current_user::text AS who
      FROM pg_roles WHERE rolname = current_user
    `
    expect(roleAttributes[0]!.superuser).toBe(false)
    expect(roleAttributes[0]!.bypassrls).toBe(false)
    expect(roleAttributes[0]!.who).toBe(testRole)
    expect(ownerOf[0]!.owner).not.toBe(testRole)

    const withoutContext = await scoped`SELECT "name" FROM "mcp_server"`
    expect(withoutContext).toHaveLength(0)

    await scoped`SELECT set_config('app.tenant_id', ${homeTenant}, false)`
    await scoped`SELECT set_config('app.rls_bypass', 'false', false)`

    const foreignRows = await scoped`
      SELECT "name", "tenant_credential_enc" FROM "mcp_server" WHERE "tenant_id" = ${foreignTenant}
    `
    expect(foreignRows).toHaveLength(0)

    const foreignUpdate = await scoped`
      UPDATE "mcp_server" SET "enabled" = false WHERE "tenant_id" = ${foreignTenant} RETURNING "id"
    `
    expect(foreignUpdate).toHaveLength(0)

    const foreignDelete = await scoped`DELETE FROM "mcp_server" WHERE "tenant_id" = ${foreignTenant} RETURNING "id"`
    expect(foreignDelete).toHaveLength(0)

    expect(
      (
        await refusalMessage(
          () => scoped`
            INSERT INTO "mcp_server" ("tenant_id", "name", "slug", "url")
            VALUES (${foreignTenant}, 'cross-tenant', 'cross-tenant', 'https://x.example.invalid/mcp')
          `,
        )
      ).toLowerCase(),
    ).toContain("row-level security")

    const created = await scoped`
      INSERT INTO "mcp_server" ("tenant_id", "name", "slug", "url", "credential_mode", "tenant_credential_enc")
      VALUES (
        ${homeTenant}, 'home-server', 'home-server', 'https://home.example.invalid/mcp',
        'tenant_shared', 'enc:home-credential-ciphertext'
      )
      RETURNING "id", "tenant_credential_enc"
    `
    expect(created[0]!.tenant_credential_enc).toBe("enc:home-credential-ciphertext")

    const visible = await scoped`SELECT "name" FROM "mcp_server"`
    expect(visible.map((row) => String(row.name))).toEqual(["home-server"])

    await scoped.end({ timeout: 5 })
  }, 90_000)
})
