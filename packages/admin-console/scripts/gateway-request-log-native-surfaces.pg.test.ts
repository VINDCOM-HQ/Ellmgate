import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { join } from "node:path"
import postgres from "postgres"
import {
  GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES,
  GatewayRequestLogErrorClassSchema,
  GatewayRequestLogOutcomeSchema,
} from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import {
  adoptDeploymentTenant,
  applyFile,
  assertThrowawayDatabase,
  boot,
  deleteMarkedRows,
  markedRowCount,
  rejectedByCheck,
  releaseDeploymentTenant,
  type DeploymentTenant,
  type RequestLogRow,
} from "./gateway-request-log-pg-fixture"
import type { Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.GATEWAY_REQUEST_LOG_SURFACE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0214_gateway_request_log_native_surfaces_and_denials"
const ROLLBACK_PATH = join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`)
const MARKER = "migration-0214-suite"
const CHECKS = [
  "gateway_request_log_source_surface_check",
  "gateway_request_log_outcome_check",
  "gateway_request_log_error_class_check",
  "gateway_usage_rollup_source_surface_check",
] as const

const refusal: RequestLogRow = {
  sourceSurface: "gateway_native_chat",
  outcome: "policy_denied",
  errorClass: "entitlement",
  errorCode: "model_not_available",
}

const legacyRows: RequestLogRow[] = [
  { sourceSurface: "gateway_chat", outcome: "ok", errorClass: "none", errorCode: null },
  {
    sourceSurface: "gateway_embeddings",
    outcome: "provider_error",
    errorClass: "provider",
    errorCode: "embeddings_outcome",
  },
  { sourceSurface: "gateway_responses_stream", outcome: "auth_denied", errorClass: "auth", errorCode: null },
]

async function constraintStates(sql: Sql): Promise<Record<string, { def: string; validated: boolean }>> {
  const rows = await sql`
    SELECT conname, pg_get_constraintdef(oid) AS def, convalidated AS validated
    FROM pg_constraint WHERE conname IN ${sql([...CHECKS])}
  `
  return Object.fromEntries(
    rows.map((row) => [String(row.conname), { def: String(row.def), validated: Boolean(row.validated) }]),
  )
}

describe.skipIf(!TEST_URL)("migration 0214 native surfaces and denial taxonomy (throwaway Postgres)", () => {
  let sql: Sql
  let tenant: DeploymentTenant

  const rejected = (row: RequestLogRow) => rejectedByCheck(sql, tenant.id, MARKER, row)
  const rows = () => markedRowCount(sql, tenant.id, MARKER)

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

  it("stores a model refusal from every Gateway surface with the new taxonomy", async () => {
    for (const sourceSurface of GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES) {
      expect(await rejected({ ...refusal, sourceSurface })).toBe(false)
    }
    for (const outcome of GatewayRequestLogOutcomeSchema.options) {
      expect(await rejected({ ...refusal, outcome })).toBe(false)
    }
    for (const errorClass of GatewayRequestLogErrorClassSchema.options) {
      expect(await rejected({ ...refusal, errorClass })).toBe(false)
    }
    expect(await rows()).toBe(
      GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES.length +
        GatewayRequestLogOutcomeSchema.options.length +
        GatewayRequestLogErrorClassSchema.options.length,
    )
    const states = await constraintStates(sql)
    for (const check of CHECKS) expect(states[check]?.validated).toBe(true)
    for (const surface of GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES) {
      expect(states.gateway_usage_rollup_source_surface_check?.def).toContain(`'${surface}'`)
    }
  })

  it("rejects look-alike surfaces, outcomes and error classes", async () => {
    const before = await rows()
    expect(await rejected({ ...refusal, sourceSurface: "gateway_native" })).toBe(true)
    expect(await rejected({ ...refusal, sourceSurface: "GATEWAY_NATIVE_CHAT" })).toBe(true)
    expect(await rejected({ ...refusal, outcome: "model_not_available" })).toBe(true)
    expect(await rejected({ ...refusal, outcome: "denied" })).toBe(true)
    expect(await rejected({ ...refusal, errorClass: "entitlements" })).toBe(true)
    expect(await rejected({ ...refusal, errorClass: "model_not_available" })).toBe(true)
    expect(await rows()).toBe(before)
  })

  it(
    "is a no-op on a second boot",
    async () => {
      const before = await constraintStates(sql)
      const count = await rows()
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect((await boot(sql, APP_ROOT)).pendingApplied).toEqual([])
      }
      expect(await constraintStates(sql)).toEqual(before)
      expect(await rows()).toBe(count)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "upgrades a database at 0213 that already holds rows without touching them",
    async () => {
      await applyFile(sql, ROLLBACK_PATH)
      await deleteMarkedRows(sql, tenant.id, MARKER)
      for (const row of legacyRows) expect(await rejected(row)).toBe(false)
      expect(await rejected(refusal)).toBe(true)
      const legacy = await sql`
      SELECT "source_surface", "outcome", "error_class", "error_code" FROM "gateway_request_log"
      WHERE "tenant_id" = ${tenant.id} AND "model" = ${MARKER} ORDER BY "source_surface"
    `

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual([MIGRATION])
      const after = await sql`
      SELECT "source_surface", "outcome", "error_class", "error_code" FROM "gateway_request_log"
      WHERE "tenant_id" = ${tenant.id} AND "model" = ${MARKER} ORDER BY "source_surface"
    `
      expect(after).toEqual(legacy)
      const states = await constraintStates(sql)
      for (const check of CHECKS) expect(states[check]?.validated).toBe(true)
      expect(await rejected(refusal)).toBe(false)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "rolls back without deleting refusal rows, then re-applies on the next boot",
    async () => {
      expect(await rejected(refusal)).toBe(false)
      const count = await rows()
      expect(count).toBeGreaterThan(legacyRows.length)

      await applyFile(sql, ROLLBACK_PATH)
      expect(await rows()).toBe(count)
      expect(await rejected(refusal)).toBe(true)
      expect(await rejected({ ...refusal, outcome: "client_error", errorClass: "validation" })).toBe(true)
      expect(
        await rejected({ sourceSurface: "gateway_chat", outcome: "ok", errorClass: "none", errorCode: null }),
      ).toBe(false)
      const rolledBack = await constraintStates(sql)
      for (const check of CHECKS) expect(rolledBack[check]?.validated).toBe(false)
      const applied = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
      expect(applied.length).toBe(0)

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual([MIGRATION])
      expect(await rows()).toBe(count + 1)
      expect(await rejected(refusal)).toBe(false)
      const states = await constraintStates(sql)
      for (const check of CHECKS) expect(states[check]?.validated).toBe(true)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
