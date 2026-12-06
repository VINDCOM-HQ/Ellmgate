import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import { planRetentionTargets, purgeBatchSql } from "../src/lib/server/observability-retention"
import { summariseWindowsSql } from "../src/lib/server/audit-auth-failure-sampling"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.OBSERVABILITY_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0207_observability_pipelines"
const TENANT = randomUUID()
const FOREIGN_TENANT = randomUUID()
const RUN = TENANT.slice(0, 8)
const marked = (label: string) => `${RUN}:${label}`
const unmarked = (value: string) => value.slice(RUN.length + 1)
const DAY_MS = 86_400_000
const dialect = new PgDialect()

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

async function exists(sql: Sql, regclass: string): Promise<boolean> {
  const rows = await sql`SELECT to_regclass(${regclass}) IS NOT NULL AS present`
  return Boolean(rows[0]?.present)
}

async function hasStoreTraceSpansColumn(sql: Sql): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'security_config' AND column_name = 'store_trace_spans'
  `
  return rows.length === 1
}

async function summarised(sql: Sql, query: SQL): Promise<number> {
  const compiled = dialect.sqlToQuery(query)
  const rows = await sql.unsafe(compiled.sql, compiled.params as never[])
  return Number(rows[0]?.summarised ?? -1)
}

function ago(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString()
}

async function seedRetentionRows(sql: Sql): Promise<void> {
  for (const [tenant, days, message] of [
    [TENANT, 5, "tenant-recent"],
    [TENANT, 45, "tenant-old"],
    [null, 5, "system-recent"],
    [null, 45, "system-old"],
    [FOREIGN_TENANT, 45, "foreign-old"],
  ] as const) {
    await sql`
      INSERT INTO "application_log" ("tenant_id", "service_name", "level", "message", "attributes", "timestamp")
      VALUES (${tenant}, 'gateway', 'info', ${marked(message)}, '{}'::jsonb, ${ago(days)})
    `
  }
  for (const [days, name] of [
    [5, "span-recent"],
    [45, "span-old"],
  ] as const) {
    await sql`
      INSERT INTO "trace_span" ("tenant_id", "trace_id", "span_id", "name", "start_time", "status", "attributes")
      VALUES (${TENANT}, 'trace-1', ${marked(name)}, ${marked(name)}, ${ago(days)}, 'ok', '{"request_id":"r-1"}'::jsonb)
    `
  }
  for (const [days, action] of [
    [400, "audit-old"],
    [100, "audit-recent"],
  ] as const) {
    await sql`
      INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "created_at")
      VALUES (${TENANT}, ${TENANT}, ${action}, 'retention_test', ${ago(days)})
    `
  }
}

async function purgeTenantTargets(sql: Sql, tenantFilter: (tenantId: string | null) => boolean): Promise<void> {
  const targets = planRetentionTargets(new Date(), [TENANT], []).filter((target) => tenantFilter(target.tenantId))
  for (const target of targets) {
    await sql.begin(async (tx) => {
      if (target.table === "audit_trail") await tx`SELECT set_config('audit_trail.allow_delete', 'on', true)`
      const compiled = dialect.sqlToQuery(purgeBatchSql(target, 1000))
      await tx.unsafe(compiled.sql, compiled.params as never[])
    })
  }
}

describe.skipIf(!TEST_URL)("migration 0207 observability pipelines (throwaway Postgres)", () => {
  let sql: Sql

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await runMigrations(sql, {
      migrationsDir: resolveMigrationsDir(APP_ROOT),
      ensurePgvector: false,
    })
    for (const [id, slug] of [
      [TENANT, `observability-${RUN}`],
      [FOREIGN_TENANT, `observability-foreign-${RUN}`],
    ] as const) {
      await sql`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES (${id}, ${slug}, ${slug}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
        ON CONFLICT DO NOTHING
      `
    }
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (sql) {
      await sql`DELETE FROM "application_log" WHERE "message" LIKE ${`${RUN}:%`}`
      await sql`DELETE FROM "trace_span" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "audit_auth_failure_window" WHERE "tenant_id" = ${TENANT}`
      await sql`DELETE FROM "observability_retention" WHERE "tenant_id" IN (${TENANT}, ${FOREIGN_TENANT})`
      await sql`DELETE FROM "security_config" WHERE "tenant_id" IN (${TENANT}, ${FOREIGN_TENANT})`
    }
    await sql?.end()
  })

  it("creates the retention, sampling and span storage objects", async () => {
    expect(await exists(sql, "public.observability_retention")).toBe(true)
    expect(await exists(sql, "public.audit_auth_failure_window")).toBe(true)
    expect(await exists(sql, "public.trace_span_tenant_request_idx")).toBe(true)
    expect(await hasStoreTraceSpansColumn(sql)).toBe(true)
  })

  it("defaults span storage on and enforces the 365 day audit minimum", async () => {
    await sql`INSERT INTO "security_config" ("tenant_id") VALUES (${TENANT}) ON CONFLICT DO NOTHING`
    const rows = await sql`SELECT "store_trace_spans" FROM "security_config" WHERE "tenant_id" = ${TENANT}`
    expect(rows[0]?.store_trace_spans).toBe(true)
    const outcome =
      await sql`INSERT INTO "observability_retention" ("tenant_id", "audit_trail_days") VALUES (${TENANT}, 90)`.then(
        () => "inserted",
        (error: unknown) => String(error),
      )
    expect(outcome).toContain("observability_retention_days_check")
  })

  it(
    "is a no-op on a second boot, which applies no migration again",
    async () => {
      await sql`
      INSERT INTO "observability_retention" ("tenant_id", "application_log_days") VALUES (${TENANT}, 14)
      ON CONFLICT ("tenant_id") DO UPDATE SET "application_log_days" = 14
    `
      const result = await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })
      expect(result.pendingApplied).toEqual([])
      const rows = await sql`SELECT "application_log_days" FROM "observability_retention" WHERE "tenant_id" = ${TENANT}`
      expect(rows[0]?.application_log_days).toBe(14)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "rolls back cleanly and re-applies through the real runner",
    async () => {
      await applyFile(sql, join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`))
      expect(await exists(sql, "public.observability_retention")).toBe(false)
      expect(await exists(sql, "public.audit_auth_failure_window")).toBe(false)
      expect(await hasStoreTraceSpansColumn(sql)).toBe(false)
      const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
      expect(tracked).toHaveLength(0)

      const result = await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })
      expect(result.pendingApplied).toEqual([MIGRATION])
      expect(await exists(sql, "public.observability_retention")).toBe(true)
      expect(await hasStoreTraceSpansColumn(sql)).toBe(true)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it("keeps rows inside the retention window and deletes only older rows for the right scope", async () => {
    await sql`DELETE FROM "observability_retention" WHERE "tenant_id" IN (${TENANT}, ${FOREIGN_TENANT})`
    await seedRetentionRows(sql)
    await purgeTenantTargets(sql, (tenantId) => tenantId === TENANT || tenantId === null)

    const logs = await sql`SELECT "message" FROM "application_log" WHERE "message" LIKE ${`${RUN}:%`}`
    expect(logs.map((row) => unmarked(String(row.message))).sort()).toEqual([
      "foreign-old",
      "system-recent",
      "tenant-recent",
    ])
    const spans = await sql`SELECT "name" FROM "trace_span" WHERE "tenant_id" = ${TENANT}`
    expect(spans.map((row) => unmarked(String(row.name)))).toEqual(["span-recent"])
    const audit =
      await sql`SELECT "action" FROM "audit_trail" WHERE "resource" = 'retention_test' AND "tenant_id" = ${TENANT}`
    expect(audit.map((row) => row.action)).toEqual(["audit-recent"])
  })

  it("still refuses an audit delete outside the authorised purge transaction", async () => {
    const outcome =
      await sql`DELETE FROM "audit_trail" WHERE "resource" = 'retention_test' AND "tenant_id" = ${TENANT}`.then(
        () => "deleted",
        (error: unknown) => String(error),
      )
    expect(outcome).toContain("append-only")
  })

  it("summarises a saturated failed-sign-in window into one aggregate audit row", async () => {
    const windowStart = new Date(Math.floor((Date.now() - 20 * 60_000) / 300_000) * 300_000).toISOString()
    await sql`
      INSERT INTO "audit_auth_failure_window" ("tenant_id", "ip_address", "path", "window_start", "attempts", "suppressed")
      VALUES (${TENANT}, '203.0.113.10', '/api/v1/models', ${windowStart}, 250, 245),
             (${TENANT}, '*', '*', ${windowStart}, 250, 0)
    `
    expect(await summarised(sql, summariseWindowsSql(new Date()))).toBeGreaterThanOrEqual(1)
    const rows = await sql`
      SELECT "details", "ip_address" FROM "audit_trail" WHERE "action" = 'auth_failure_aggregate' AND "tenant_id" = ${TENANT}
    `
    expect(rows).toHaveLength(1)
    expect(rows[0]?.ip_address).toBe("203.0.113.10")
    expect(rows[0]?.details).toMatchObject({ attempts: 250, suppressed: 245, sampled: 5, path: "/api/v1/models" })
    await summarised(sql, summariseWindowsSql(new Date()))
    const again =
      await sql`SELECT 1 FROM "audit_trail" WHERE "action" = 'auth_failure_aggregate' AND "tenant_id" = ${TENANT}`
    expect(again).toHaveLength(1)
  })
})
