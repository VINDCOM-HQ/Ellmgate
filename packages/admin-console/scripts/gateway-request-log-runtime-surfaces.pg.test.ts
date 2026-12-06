import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import {
  adoptDeploymentTenant,
  applyFile,
  assertThrowawayDatabase,
  boot,
  deleteMarkedRows,
  markedSurfaceCounts,
  rejectedByCheck,
  releaseDeploymentTenant,
  type DeploymentTenant,
} from "./gateway-request-log-pg-fixture"
import type { Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.GATEWAY_REQUEST_LOG_SURFACE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0210_gateway_request_log_runtime_surfaces"
const MIGRATIONS_DIR = join(APP_ROOT, "migrations")
const LATER_MIGRATIONS_ON_THESE_CHECKS = ["0214_gateway_request_log_native_surfaces_and_denials"] as const
const REAPPLIED = [MIGRATION, ...LATER_MIGRATIONS_ON_THESE_CHECKS]
const MARKER = "migration-0210-suite"
const REQUEST_LOG_CHECK = "gateway_request_log_source_surface_check"
const ROLLUP_CHECK = "gateway_usage_rollup_source_surface_check"
const SURFACES_INTRODUCED_BY_0210 = [
  "gateway_chat",
  "gateway_chat_stream",
  "gateway_responses",
  "gateway_responses_stream",
  "gateway_embeddings",
] as const

function rollbackPath(name: string): string {
  return join(MIGRATIONS_DIR, "rollback", `${name}.down.sql`)
}

async function rollBackThrough0210(sql: Sql): Promise<void> {
  for (const later of [...LATER_MIGRATIONS_ON_THESE_CHECKS].reverse()) await applyFile(sql, rollbackPath(later))
  await applyFile(sql, rollbackPath(MIGRATION))
}

function laterMigrationsOnTheseChecks(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql") && file > `${MIGRATION}.sql`)
    .filter((file) => {
      const text = readFileSync(join(MIGRATIONS_DIR, file), "utf8")
      return text.includes(REQUEST_LOG_CHECK) || text.includes(ROLLUP_CHECK)
    })
    .map((file) => file.slice(0, -".sql".length))
    .sort()
}

describe("migration 0210 rollback chain", () => {
  it("rolls back every later migration that redefines the same checks before 0210 itself", () => {
    expect(laterMigrationsOnTheseChecks()).toEqual([...LATER_MIGRATIONS_ON_THESE_CHECKS])
  })
})

async function constraintState(sql: Sql, name: string): Promise<{ oid: number; def: string; validated: boolean }> {
  const rows = await sql`
    SELECT oid::int AS oid, pg_get_constraintdef(oid) AS def, convalidated AS validated
    FROM pg_constraint WHERE conname = ${name}
  `
  const row = rows[0]
  if (!row) throw new Error(`missing constraint ${name}`)
  return { oid: Number(row.oid), def: String(row.def), validated: Boolean(row.validated) }
}

describe.skipIf(!TEST_URL)("migration 0210 gateway request-log runtime surfaces (throwaway Postgres)", () => {
  let sql: Sql
  let tenant: DeploymentTenant

  const insertRejected = (sourceSurface: string) =>
    rejectedByCheck(sql, tenant.id, MARKER, { sourceSurface, outcome: "ok", errorClass: "none", errorCode: null })
  const surfaceCounts = () => markedSurfaceCounts(sql, tenant.id, MARKER)

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await boot(sql, APP_ROOT)
    tenant = await adoptDeploymentTenant(sql)
    await deleteMarkedRows(sql, tenant.id, MARKER)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!sql) return
    await boot(sql, APP_ROOT)
    if (tenant) await releaseDeploymentTenant(sql, tenant, MARKER)
    await sql.end()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  it("rolls back to the pre-0210 allowlist that rejected every non-chat Gateway surface", async () => {
    await rollBackThrough0210(sql)
    const applied = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
    expect(applied.length).toBe(0)

    expect(await insertRejected("gateway_chat")).toBe(false)
    for (const surface of [
      "gateway_chat_stream",
      "gateway_responses",
      "gateway_responses_stream",
      "gateway_embeddings",
    ]) {
      expect(await insertRejected(surface)).toBe(true)
    }
    const rollup = await constraintState(sql, ROLLUP_CHECK)
    expect(rollup.def).not.toContain("gateway_responses_stream")
  })

  it(
    "applies through the real runner and accepts every Gateway runtime surface it introduced",
    async () => {
      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual(REAPPLIED)

      const requestLog = await constraintState(sql, REQUEST_LOG_CHECK)
      expect(requestLog.validated).toBe(true)
      const rollup = await constraintState(sql, ROLLUP_CHECK)
      expect(rollup.validated).toBe(true)
      for (const surface of SURFACES_INTRODUCED_BY_0210) {
        expect(requestLog.def).toContain(`'${surface}'`)
        expect(rollup.def).toContain(`'${surface}'`)
        expect(await insertRejected(surface)).toBe(false)
      }
      for (const legacy of ["gateway_proxy", "integration_key", "admin_console", "agent", "unknown"]) {
        expect(requestLog.def).toContain(`'${legacy}'`)
      }
      expect(await insertRejected("gateway_bogus_surface")).toBe(true)
      expect(await insertRejected("GATEWAY_RESPONSES_STREAM")).toBe(true)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "is a no-op on a second boot",
    async () => {
      const beforeRequestLog = await constraintState(sql, REQUEST_LOG_CHECK)
      const beforeRollup = await constraintState(sql, ROLLUP_CHECK)
      const beforeCounts = await surfaceCounts()

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await boot(sql, APP_ROOT)
        expect(result.pendingApplied).toEqual([])
      }

      expect(await constraintState(sql, REQUEST_LOG_CHECK)).toEqual(beforeRequestLog)
      expect(await constraintState(sql, ROLLUP_CHECK)).toEqual(beforeRollup)
      expect(await surfaceCounts()).toEqual(beforeCounts)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "rolls back without deleting rows written on the new surfaces, then re-applies on the next boot",
    async () => {
      const beforeCounts = await surfaceCounts()
      expect(beforeCounts.gateway_responses_stream).toBeGreaterThan(0)

      await rollBackThrough0210(sql)
      expect(await surfaceCounts()).toEqual(beforeCounts)
      expect(await insertRejected("gateway_responses_stream")).toBe(true)
      expect((await constraintState(sql, REQUEST_LOG_CHECK)).validated).toBe(false)

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual(REAPPLIED)
      expect((await constraintState(sql, REQUEST_LOG_CHECK)).validated).toBe(true)
      expect(await insertRejected("gateway_responses_stream")).toBe(false)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
