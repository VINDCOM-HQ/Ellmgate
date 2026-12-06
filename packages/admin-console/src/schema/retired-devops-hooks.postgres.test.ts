import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"

const migrationsDir = join(process.cwd(), "migrations")
const scratchDatabase = `admin_console_test_retired_features_${randomBytes(6).toString("hex")}`
const retirement = "0181_retire_devops_and_hooks"
const historicalMigrations = ["0007_add-devops-config", "0038_add-commit-pr-templates", "0040_add-hooks-config"]

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function databaseUrl(name: string): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!/test/i.test(configuredUrl()?.pathname ?? "")) return false
  const sql = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3 })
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
if (!available && process.env.ELLMGATE_REQUIRE_RETIRED_FEATURE_DB_TEST === "1") {
  throw new Error("Retired feature PostgreSQL proof requires a reachable test DATABASE_URL and Admin Console cwd")
}
if (!available) console.warn("[retired-devops-hooks.postgres] skipped — needs a reachable test DATABASE_URL")

async function restoreHistoricalTables(sql: postgres.Sql): Promise<void> {
  for (const name of historicalMigrations) {
    const content = readFileSync(join(migrationsDir, `${name}.sql`), "utf8")
    for (const statement of content
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .filter(Boolean)) {
      await sql.unsafe(statement)
    }
  }
}

async function expectRetired(sql: postgres.Sql): Promise<void> {
  const rows =
    await sql`SELECT to_regclass('public.devops_config') AS devops, to_regclass('public.hooks_config') AS hooks`
  expect(rows[0]).toEqual({ devops: null, hooks: null })
}

describe.skipIf(!available)("DevOps and Hooks retirement — real PostgreSQL startup", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("fresh install, re-applied retirement and restart keep features retired and preserve policy data", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await admin.end()
    }

    const { initDbForScripts } = await import("#db")
    initDbForScripts(databaseUrl(scratchDatabase))
    const { runAutoMigrations } = await import("../lib/server/auto-migrate")
    const owner = postgres(databaseUrl(scratchDatabase), { max: 1 })
    try {
      await runAutoMigrations()
      await expectRetired(owner)
      expect(await owner`SELECT name FROM __migrations WHERE name = ${retirement}`).toHaveLength(1)
      expect(await owner`SELECT name FROM __migrations WHERE name IN ${owner(historicalMigrations)}`).toHaveLength(3)

      const tenantId = randomUUID()
      const policyId = randomUUID()
      await owner`
        INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
        VALUES (${tenantId}, 'Retirement test', 'retirement-test', ${tenantId}, ${tenantId}, ${await testAuditSigningKeyEnc()})
      `
      await owner`
        INSERT INTO policy (id, tenant_id, name, type, rules)
        VALUES (${policyId}, ${tenantId}, 'Retained policy', 'tool', '[{"permission":"shell","pattern":"*","action":"ask"}]'::jsonb)
      `
      const retainedPolicy = await owner`SELECT * FROM policy WHERE id = ${policyId}`
      const retainedTenant = await owner`SELECT id, name, slug, enabled, created_at FROM tenant WHERE id = ${tenantId}`

      await restoreHistoricalTables(owner)
      await owner`INSERT INTO devops_config (tenant_id, enabled) VALUES (${tenantId}, true)`
      await owner`
        INSERT INTO hooks_config (tenant_id, name, event, tool_pattern, command)
        VALUES (${tenantId}, 'retired-hook', 'PreToolUse', '*', 'echo retired')
      `
      await owner`DELETE FROM __migrations WHERE name = ${retirement}`

      await runAutoMigrations()
      await expectRetired(owner)
      expect(await owner`SELECT name FROM __migrations WHERE name = ${retirement}`).toHaveLength(1)
      await runAutoMigrations()
      await expectRetired(owner)
      expect(await owner`SELECT * FROM policy WHERE id = ${policyId}`).toEqual(retainedPolicy)
      expect(await owner`SELECT id, name, slug, enabled, created_at FROM tenant WHERE id = ${tenantId}`).toEqual(
        retainedTenant,
      )
    } finally {
      await owner.end()
    }
  }, 180_000)
})
