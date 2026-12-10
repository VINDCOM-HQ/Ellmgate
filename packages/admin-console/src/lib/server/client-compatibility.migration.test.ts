import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const MIGRATION = "0300_client_compatibility"
const SCRATCH_DB = `admin_console_test_client_compat_${randomBytes(6).toString("hex")}`
const APP_ROLE = `client_compat_rls_${randomBytes(6).toString("hex")}`
const CONSTRAINTS = ["agent_registration_config_contract_range", "agent_registration_config_status_shape"]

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

function urlForDatabase(name: string): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${name}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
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

const migrationsDir = join(process.cwd(), "migrations")
const forwardPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, "rollback", `${MIGRATION}.down.sql`)
const available =
  isDedicatedTestDatabase() && existsSync(forwardPath) && existsSync(rollbackPath) && (await serverReachable())

if (!available) {
  console.warn(`[${MIGRATION}] skipped: needs a reachable Postgres and a DATABASE_URL naming a 'test' database`)
}

function statementsOf(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

type ReportShape = { columns: string[]; constraints: string[]; signalTable: boolean; rls: boolean[]; tracked: boolean }

async function reportShape(sql: postgres.Sql): Promise<ReportShape> {
  const columns = await sql<{ name: string; type: string; length: number | null }[]>`
    SELECT column_name AS name, data_type AS type, character_maximum_length AS length
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'agent_registration'
      AND column_name IN ('config_status', 'config_contract')
    ORDER BY column_name
  `
  const constraints = await sql<{ name: string }[]>`
    SELECT conname AS name FROM pg_constraint
    WHERE conrelid = 'public.agent_registration'::regclass AND conname = ANY(${CONSTRAINTS})
    ORDER BY conname
  `
  const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
  const [table] = await sql<{ rls: boolean; forced: boolean }[]>`
    SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
    WHERE oid = to_regclass('public.client_compatibility_signal')
  `
  return {
    columns: columns.map((column) => `${column.name}:${column.type}:${column.length ?? "-"}`),
    constraints: constraints.map((constraint) => constraint.name),
    signalTable: table !== undefined,
    rls: table ? [table.rls, table.forced] : [],
    tracked: tracked.length > 0,
  }
}

const APPLIED: ReportShape = {
  columns: ["config_contract:integer:-", "config_status:character varying:64"],
  constraints: CONSTRAINTS,
  signalTable: true,
  rls: [true, true],
  tracked: true,
}

const ROLLED_BACK: ReportShape = { columns: [], constraints: [], signalTable: false, rls: [], tracked: false }

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(urlForDatabase("postgres"), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS "${APP_ROLE}"`)
  } finally {
    await admin.end()
  }
}

async function insertSignal(sql: postgres.Sql, tenantId: string, deviceKey: string, reason = "audit_content_unknown") {
  return sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await tx`
      INSERT INTO "client_compatibility_signal" (tenant_id, source, device_key, agent_type, client_version, reason)
      VALUES (${tenantId}, 'audit_batch', ${deviceKey}, 'tui', '1.2.0', ${reason})
    `
  })
}

async function visibleSignals(sql: postgres.Sql, tenantId: string): Promise<string[]> {
  return sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${APP_ROLE}"`)
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    await tx`SELECT set_config('app.rls_bypass', 'false', true)`
    const rows = await tx<
      { device_key: string }[]
    >`SELECT device_key FROM "client_compatibility_signal" ORDER BY device_key`
    return rows.map((row) => row.device_key)
  })
}

async function insertRegistration(sql: postgres.Sql, fields: { status: string | null; contract: number | null }) {
  return sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await tx`
      INSERT INTO "agent_registration" (tenant_id, user_id, hostname, agent_version, agent_type, config_status, config_contract)
      VALUES (gen_random_uuid(), gen_random_uuid(), 'migration-host', '1.0.0', 'tui', ${fields.status}, ${fields.contract})
    `
  })
}

describe.skipIf(!available)(`${MIGRATION} on a throwaway Postgres`, () => {
  afterAll(async () => {
    if (available) await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test(
    "applies on boot, is idempotent, refuses malformed values, isolates tenants, rolls back cleanly and re-applies",
    async () => {
      const admin = postgres(urlForDatabase("postgres"), { max: 1 })
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
        await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
      } finally {
        await admin.end()
      }

      const { initDbForScripts } = await import("#db")
      initDbForScripts(urlForDatabase(SCRATCH_DB))
      const { runAutoMigrations } = await import("./auto-migrate")
      await runAutoMigrations()

      const inspector = postgres(urlForDatabase(SCRATCH_DB), { max: 1 })
      try {
        expect(await reportShape(inspector)).toEqual(APPLIED)

        for (const statement of statementsOf(forwardPath)) await inspector.unsafe(statement)
        expect(await reportShape(inspector)).toEqual(APPLIED)

        await insertRegistration(inspector, { status: "engine_update_required", contract: 1 })
        await insertRegistration(inspector, { status: null, contract: null })
        await expect(insertRegistration(inspector, { status: "Bad Value;", contract: 1 })).rejects.toThrow()
        await expect(insertRegistration(inspector, { status: null, contract: 10_001 })).rejects.toThrow()
        await expect(insertRegistration(inspector, { status: null, contract: -1 })).rejects.toThrow()

        const tenantA = "a1000000-0000-4000-8000-0000000000a1"
        const tenantB = "b1000000-0000-4000-8000-0000000000b1"
        await insertSignal(inspector, tenantA, "device-a")
        await insertSignal(inspector, tenantB, "device-b")
        await expect(insertSignal(inspector, tenantA, "bad key with spaces")).rejects.toThrow()
        await expect(insertSignal(inspector, tenantA, "device-c", "Bad-Reason")).rejects.toThrow()
        await inspector.unsafe(`CREATE ROLE "${APP_ROLE}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
        await inspector.unsafe(`GRANT SELECT ON "client_compatibility_signal" TO "${APP_ROLE}"`)
        expect(await visibleSignals(inspector, tenantA)).toEqual(["device-a"])
        expect(await visibleSignals(inspector, tenantB)).toEqual(["device-b"])
        await inspector.unsafe(`REVOKE ALL ON "client_compatibility_signal" FROM "${APP_ROLE}"`)

        for (const statement of statementsOf(rollbackPath)) await inspector.unsafe(statement)
        expect(await reportShape(inspector)).toEqual(ROLLED_BACK)

        for (const statement of statementsOf(rollbackPath)) await inspector.unsafe(statement)

        await runAutoMigrations()
        expect(await reportShape(inspector)).toEqual(APPLIED)
      } finally {
        await inspector.end()
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
