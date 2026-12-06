import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { copyFile, readdir, readFile } from "node:fs/promises"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import {
  MIGRATION_CHAIN_TIMEOUT_MS,
  SCRATCH_TEARDOWN_TIMEOUT_MS,
} from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATIONS_DIR = resolveMigrationsDir(APP_ROOT)
const TENANT = "b0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-4000-8000-0000000000ff"
const SCENARIOS = ["fresh", "older", "at0199"] as const

type Scenario = (typeof SCENARIOS)[number]

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

function scenarioUrl(scenario: Scenario): string {
  const parsed = new URL(TEST_URL!)
  parsed.pathname = `${parsed.pathname.replace(/^\//, "")}_${scenario}`
  return parsed.toString()
}

function databaseName(scenario: Scenario): string {
  return new URL(scenarioUrl(scenario)).pathname.replace(/^\//, "")
}

async function migrationsUpTo(lastExclusive: string): Promise<ScratchDir> {
  const dir = await createScratchDir("ellmgate-migrations-test")
  const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith(".sql") && file < lastExclusive)
  for (const file of files) await copyFile(join(MIGRATIONS_DIR, file), join(dir.path, file))
  return dir
}

async function boot(sql: Sql, migrationsDir: string = MIGRATIONS_DIR) {
  return runMigrations(sql, { migrationsDir })
}

async function usageIndex(sql: Sql): Promise<{ oid: number; nnd: boolean; columns: number } | null> {
  const rows = await sql`
    SELECT i.indexrelid::int AS oid, i.indnullsnotdistinct AS nnd, i.indnatts AS columns
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.token_usage_daily_unique_idx')
  `
  const row = rows[0]
  return row ? { oid: Number(row.oid), nnd: Boolean(row.nnd), columns: Number(row.columns) } : null
}

async function hostIndex(sql: Sql): Promise<{ oid: number; unique: boolean } | null> {
  const rows = await sql`
    SELECT i.indexrelid::int AS oid, i.indisunique AS uniq
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.agent_reg_tenant_user_host_idx')
  `
  const row = rows[0]
  return row ? { oid: Number(row.oid), unique: Boolean(row.uniq) } : null
}

async function columnExists(sql: Sql, table: string, column: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
  `
  return rows.length > 0
}

async function seedTenants(sql: Sql): Promise<void> {
  for (const [id, slug] of [
    [TENANT, "boot-test-tenant"],
    [FOREIGN_TENANT, "boot-foreign-tenant"],
  ] as const) {
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${id}, ${slug}, ${slug}, ${id}, ${id}, ${await testAuditSigningKeyEnc()}) ON CONFLICT DO NOTHING
    `
  }
}

async function seedNullKeyDuplicates(sql: Sql): Promise<void> {
  await seedTenants(sql)
  for (const input of [100, 200, 300]) {
    await sql`
      INSERT INTO "token_usage_daily"
        ("tenant_id", "user_id", "agent_id", "date", "model", "provider", "input_tokens", "cost_micro_cents", "request_count")
      VALUES (${TENANT}, NULL, NULL, '2026-10-01', 'gpt-x', 'openai', ${input}, ${input / 10}, 1)
    `
  }
  await sql`
    INSERT INTO "token_usage_daily"
      ("tenant_id", "user_id", "agent_id", "date", "model", "provider", "input_tokens", "cost_micro_cents", "request_count")
    VALUES (${FOREIGN_TENANT}, NULL, NULL, '2026-10-01', 'gpt-x', 'openai', 9, 0, 1)
  `
}

async function usageTotals(sql: Sql) {
  const rows = await sql`
    SELECT "tenant_id", sum("input_tokens")::int AS input, sum("cost_micro_cents")::int AS cost,
           sum("request_count")::int AS requests, count(*)::int AS n
    FROM "token_usage_daily" GROUP BY "tenant_id" ORDER BY "tenant_id"
  `
  return rows.map((row) => ({ ...row }))
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(await readFile(path, "utf-8"))) {
    await sql.unsafe(statement)
  }
}

async function expectStableAcrossBoots(sql: Sql): Promise<void> {
  const usageBefore = await usageIndex(sql)
  const hostBefore = await hostIndex(sql)
  expect(usageBefore).toMatchObject({ nnd: true, columns: 7 })
  expect(hostBefore).toMatchObject({ unique: false })
  await boot(sql)
  await boot(sql)
  expect(await usageIndex(sql)).toEqual(usageBefore)
  expect(await hostIndex(sql)).toEqual(hostBefore)
}

describe.skipIf(!TEST_URL)("console boot migrations on PostgreSQL 15+ (throwaway Postgres)", () => {
  const clients = new Map<Scenario, Sql>()
  const tempDirs: ScratchDir[] = []
  let admin: Sql

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    const adminUrl = new URL(TEST_URL!)
    adminUrl.pathname = "/postgres"
    admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} })
    for (const scenario of SCENARIOS) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName(scenario)}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${databaseName(scenario)}"`)
      clients.set(scenario, postgres(scenarioUrl(scenario), { max: 1, onnotice: () => {} }))
    }
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    for (const client of clients.values()) await client.end()
    for (const scenario of SCENARIOS)
      await admin?.unsafe(`DROP DATABASE IF EXISTS "${databaseName(scenario)}" WITH (FORCE)`)
    await admin?.end()
    for (const dir of tempDirs) await removeScratchDir(dir)
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  it("boots a fresh install and does not rebuild indexes on later boots", async () => {
    const sql = clients.get("fresh")!
    await boot(sql)
    await expectStableAcrossBoots(sql)
  }, 240_000)

  it("boots a database at a pre-0059 migration that holds NULL-key duplicates", async () => {
    const sql = clients.get("older")!
    const dir = await migrationsUpTo("0059")
    tempDirs.push(dir)
    await boot(sql, dir.path)
    await seedNullKeyDuplicates(sql)
    await boot(sql)
    expect(await usageTotals(sql)).toEqual([
      { tenant_id: TENANT, input: 600, cost: 60, requests: 3, n: 1 },
      { tenant_id: FOREIGN_TENANT, input: 9, cost: 0, requests: 1, n: 1 },
    ])
    await expectStableAcrossBoots(sql)
  }, 240_000)

  it("boots a database at 0199 that holds NULL-key duplicates", async () => {
    const sql = clients.get("at0199")!
    const dir = await migrationsUpTo("0200")
    tempDirs.push(dir)
    await boot(sql, dir.path)
    expect(await usageIndex(sql)).toMatchObject({ nnd: false, columns: 7 })
    await seedNullKeyDuplicates(sql)
    const result = await boot(sql)
    expect(result.pendingApplied[0]).toBe("0200_token_usage_daily_nulls_not_distinct")
    expect(await usageTotals(sql)).toEqual([
      { tenant_id: TENANT, input: 600, cost: 60, requests: 3, n: 1 },
      { tenant_id: FOREIGN_TENANT, input: 9, cost: 0, requests: 1, n: 1 },
    ])
    await expectStableAcrossBoots(sql)
  }, 240_000)

  it("applies, rolls back and re-applies 0202", async () => {
    const sql = clients.get("at0199")!
    const name = "0202_device_credential_user_suspension"
    for (const [table, column] of [
      ["agent_registration", "device_id"],
      ["agent_registration", "device_secret_hash"],
      ["user", "suspended_at"],
      ["user", "suspended_by"],
      ["token_usage_event", "idempotency_key"],
    ] as const) {
      expect(await columnExists(sql, table, column)).toBe(true)
    }

    await applyFile(sql, join(MIGRATIONS_DIR, "rollback", `${name}.down.sql`))
    expect(await columnExists(sql, "agent_registration", "device_id")).toBe(false)
    expect(await columnExists(sql, "user", "suspended_at")).toBe(false)
    expect(await columnExists(sql, "token_usage_event", "idempotency_key")).toBe(false)
    expect(await hostIndex(sql)).toMatchObject({ unique: true })
    expect(await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${name}`).toHaveLength(0)

    const result = await boot(sql)
    expect(result.pendingApplied).toEqual([name])
    expect(await columnExists(sql, "agent_registration", "device_id")).toBe(true)
    expect(await columnExists(sql, "user", "suspended_by")).toBe(true)
    await expectStableAcrossBoots(sql)
  }, 240_000)

  it("lets two devices share a hostname but never a device id", async () => {
    const sql = clients.get("at0199")!
    const [user] = await sql`
      INSERT INTO "user" ("tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
      VALUES (${TENANT}, 'boot-device-user', 'boot-device-user', 'device@example.test', 'Device User')
      RETURNING "id"
    `
    const insert = async (deviceId: string): Promise<"ok" | "rejected"> => {
      try {
        await sql`
      INSERT INTO "agent_registration" ("tenant_id", "user_id", "hostname", "agent_version", "device_id")
      VALUES (${TENANT}, ${user!.id}, 'shared-host', '1.0.0', ${deviceId})
        `
        return "ok"
      } catch {
        return "rejected"
      }
    }
    expect(await insert("device-a")).toBe("ok")
    expect(await insert("device-b")).toBe("ok")
    expect(await insert("device-a")).toBe("rejected")
  })
})
