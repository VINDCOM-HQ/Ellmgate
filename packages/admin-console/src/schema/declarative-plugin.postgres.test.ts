import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const scratchDatabase = `admin_console_test_declarative_plugin_${randomBytes(6).toString("hex")}`
const testRole = `declarative_plugin_test_${randomBytes(6).toString("hex")}`
const testPassword = randomBytes(18).toString("hex")
const homeTenant = "33330000-0000-4000-8000-000000000001"
const foreignTenant = "44440000-0000-4000-8000-000000000002"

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
    await sql.end()
  }
}

const available = existsSync(migrationsDir) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_PLUGIN_DB_TEST === "1") {
  throw new Error("Required declarative plugin PostgreSQL proof cannot run: configure a reachable test DATABASE_URL")
}

if (!available) {
  console.warn("[declarative-plugin.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function cleanup(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS "${testRole}"`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)("declarative plugin RLS and revision — real Postgres", () => {
  afterAll(cleanup, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("tenant context gates CRUD and every mutation advances policy revision", async () => {
    const maintenance = postgres(maintenanceUrl(), { max: 1 })
    try {
      await maintenance.unsafe(`CREATE ROLE "${testRole}" LOGIN PASSWORD '${testPassword}'`)
      await maintenance.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await maintenance.end()
    }

    const owner = postgres(scratchUrl(), { max: 1 })
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratchUrl())
    const { runAutoMigrations } = await import("../lib/server/auto-migrate")
    await runAutoMigrations()
    const applied = await owner`SELECT name FROM __migrations WHERE name = '0167_declarative_plugin_rls_revision'`
    expect(applied).toHaveLength(1)
    const beforeRestart =
      await owner`SELECT oid FROM pg_trigger WHERE tgname = 'declarative_plugin_bump_tenant_policy_revision'`
    await runAutoMigrations()
    const afterRestart =
      await owner`SELECT oid FROM pg_trigger WHERE tgname = 'declarative_plugin_bump_tenant_policy_revision'`
    expect(beforeRestart).toHaveLength(1)
    expect(afterRestart).toEqual(beforeRestart)
    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      await tx`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES
          (${homeTenant}, 'Home', 'plugin-home', ${homeTenant}, ${homeTenant}, ${await testAuditSigningKeyEnc()}),
          (${foreignTenant}, 'Foreign control', 'plugin-foreign', ${foreignTenant}, ${foreignTenant}, ${await testAuditSigningKeyEnc()})
      `
      await tx`
        INSERT INTO "declarative_plugin" ("id", "tenant_id", "name", "manifest")
        VALUES (${randomUUID()}, ${foreignTenant}, 'foreign-plugin', ${tx.json({ name: "foreign-plugin" })})
      `
    })
    await owner.unsafe(`GRANT USAGE ON SCHEMA public TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, UPDATE ON "tenant" TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "declarative_plugin" TO "${testRole}"`)
    await owner.end()

    const scoped = postgres(scratchUrl({ username: testRole, password: testPassword }), { max: 1 })
    const withoutContext = await scoped`SELECT "name" FROM "declarative_plugin"`
    expect(withoutContext).toHaveLength(0)

    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`

      const foreignRows = await tx`SELECT "name" FROM "declarative_plugin" WHERE "tenant_id" = ${foreignTenant}`
      expect(foreignRows).toHaveLength(0)
      const foreignUpdate = await tx`
        UPDATE "declarative_plugin" SET "enabled" = false WHERE "tenant_id" = ${foreignTenant} RETURNING "id"
      `
      expect(foreignUpdate).toHaveLength(0)
    })

    await expect(
      scoped.begin(async (tx) => {
        await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
        await tx`SELECT set_config('app.rls_bypass', 'false', true)`
        await tx`
          INSERT INTO "declarative_plugin" ("tenant_id", "name", "manifest")
          VALUES (${foreignTenant}, 'cross-tenant', ${tx.json({ name: "cross-tenant" })})
        `
      }),
    ).rejects.toThrow()

    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      const revision = async () =>
        Number((await tx`SELECT "policy_revision" FROM "tenant" WHERE "id" = ${homeTenant}`)[0]!.policy_revision)
      const start = await revision()
      const [created] = await tx`
        INSERT INTO "declarative_plugin" ("tenant_id", "name", "manifest")
        VALUES (${homeTenant}, 'weather', ${tx.json({ name: "weather" })}) RETURNING "id"
      `
      const afterInsert = await revision()
      await tx`UPDATE "declarative_plugin" SET "enabled" = false WHERE "id" = ${created!.id}`
      const afterUpdate = await revision()
      await tx`DELETE FROM "declarative_plugin" WHERE "id" = ${created!.id}`
      const afterDelete = await revision()
      expect(afterInsert).toBeGreaterThan(start)
      expect(afterUpdate).toBeGreaterThan(afterInsert)
      expect(afterDelete).toBeGreaterThan(afterUpdate)
    })
    await scoped.end()

    const recovery = postgres(scratchUrl(), { max: 1 })
    try {
      await recovery`DELETE FROM __migrations WHERE name = '0167_declarative_plugin_rls_revision'`
      await recovery`ALTER TABLE declarative_plugin RENAME TO declarative_plugin_unavailable`
      try {
        await expect(runAutoMigrations()).rejects.toThrow("Migration failed: 0167_declarative_plugin_rls_revision")
        const failed = await recovery`SELECT name FROM __migrations WHERE name = '0167_declarative_plugin_rls_revision'`
        expect(failed).toHaveLength(0)
      } finally {
        await recovery`ALTER TABLE declarative_plugin_unavailable RENAME TO declarative_plugin`
      }
      await runAutoMigrations()
      const retried = await recovery`SELECT name FROM __migrations WHERE name = '0167_declarative_plugin_rls_revision'`
      expect(retried).toHaveLength(1)
    } finally {
      await recovery.end()
    }
  }, 60_000)
})
