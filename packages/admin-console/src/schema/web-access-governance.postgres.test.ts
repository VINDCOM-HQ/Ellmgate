import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { parseMigrationStatements } from "../../scripts/run-migrations"
import {
  WebAccessEventInput,
  insertWebAccessEventsWithRetention,
  countWebAccessEvents,
  selectWebAccessEventsPage,
} from "#lib/server/web-access-events.ts"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const baseMigration = join(migrationsDir, "0008_add-web-search-policy.sql")
const rlsFunctionMigration = join(migrationsDir, "0175_mcp_tenant_isolation_rls.sql")
const backendMigration = join(migrationsDir, "0187_web_search_backend.sql")
const governanceMigration = join(migrationsDir, "0188_web_access_governance.sql")
const localServicesMigration = join(migrationsDir, "0190_web_access_local_services.sql")
const detailSplitMigration = join(migrationsDir, "0267_web_access_event_detail_split.sql")
const detailSplitRollback = join(migrationsDir, "rollback", "0267_web_access_event_detail_split.down.sql")
const localServicesRollback = join(migrationsDir, "rollback/0190_web_access_local_services.down.sql")
const suffix = randomBytes(6).toString("hex")
const scratchDatabase = `admin_console_test_web_access_governance_${suffix}`
const appRole = `web_access_rls_test_${suffix}`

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

const available = existsSync(governanceMigration) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_WEB_SEARCH_DB_TEST === "1") {
  throw new Error("Web access governance PostgreSQL proof requires a reachable test DATABASE_URL")
}

if (!available) {
  console.warn("[web-access-governance.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function applyMigration(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

async function applyRlsFunction(sql: postgres.Sql): Promise<void> {
  const [createFunction] = parseMigrationStatements(readFileSync(rlsFunctionMigration, "utf8"))
  if (!createFunction) throw new Error("0175 no longer starts with the tenant RLS function")
  await sql.unsafe(createFunction)
}

async function rejectionCode(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run()
  } catch (error) {
    const { code, constraint_name } = error as { code?: string; constraint_name?: string }
    return { code, constraint: constraint_name }
  }
  return {}
}

function event(overrides: Record<string, unknown> = {}) {
  return WebAccessEventInput.parse({
    occurredAt: "2026-09-26T01:00:00.000Z",
    userSubject: "user-1",
    kind: "search",
    outcome: "allowed",
    host: "docs.example.com",
    clientReported: false,
    ...overrides,
  })
}

describe.skipIf(!available)("0188 web access governance — real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${appRole}"`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("migrates twice, keeps tenants apart, enforces checks and retention", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
      await admin.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    } finally {
      await admin.end()
    }

    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
      await applyRlsFunction(sql)
      await applyMigration(sql, baseMigration)
      await applyMigration(sql, backendMigration)

      const tenantA = randomUUID()
      const tenantB = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${tenantA}), (${tenantB})`
      await sql`INSERT INTO web_search_policy (tenant_id) VALUES (${tenantA})`

      await applyMigration(sql, governanceMigration)
      await applyMigration(sql, governanceMigration)

      const [existing] = await sql`
        SELECT enforcement, record_search_terms FROM web_search_policy WHERE tenant_id = ${tenantA}
      `
      expect(existing).toEqual({ enforcement: "enforce", record_search_terms: false })

      await applyMigration(sql, localServicesMigration)
      await applyMigration(sql, localServicesMigration)
      const [localServices] = await sql`
        SELECT allow_local_services FROM web_search_policy WHERE tenant_id = ${tenantA}
      `
      expect(localServices).toEqual({ allow_local_services: true })
      await sql`INSERT INTO web_search_policy (tenant_id) VALUES (${tenantB})`
      const [fresh] = await sql`SELECT allow_local_services FROM web_search_policy WHERE tenant_id = ${tenantB}`
      expect(fresh).toEqual({ allow_local_services: true })
      await sql`DELETE FROM web_search_policy WHERE tenant_id = ${tenantB}`
      expect(
        await rejectionCode(
          () => sql`UPDATE web_search_policy SET allow_local_services = NULL WHERE tenant_id = ${tenantA}`,
        ),
      ).toEqual({ code: "23502" })
      await sql`CREATE TABLE IF NOT EXISTS "__migrations" ("name" text PRIMARY KEY)`
      await applyMigration(sql, localServicesRollback)
      const [dropped] = await sql`
        SELECT count(*)::int AS columns FROM information_schema.columns
        WHERE table_name = 'web_search_policy' AND column_name = 'allow_local_services'
      `
      expect(dropped).toEqual({ columns: 0 })
      await applyMigration(sql, localServicesMigration)

      for (const detail of [
        "category:adult",
        "client_reported",
        "client_reported:category:gambling",
        "policy",
        "junk",
      ]) {
        await sql`
          INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome, detail)
          VALUES (${tenantA}, now(), 'legacy', 'shell_egress', 'blocked', ${detail})
        `
      }
      await applyMigration(sql, detailSplitMigration)
      const split = await sql`
        SELECT detail, category_id, client_reported FROM web_access_event
        WHERE user_subject = 'legacy' ORDER BY detail NULLS FIRST, category_id NULLS FIRST, client_reported
      `
      expect(split.map((row) => ({ ...row }))).toEqual([
        { detail: null, category_id: null, client_reported: false },
        { detail: null, category_id: null, client_reported: true },
        { detail: "category", category_id: "adult", client_reported: false },
        { detail: "category", category_id: "gambling", client_reported: true },
        { detail: "policy", category_id: null, client_reported: false },
      ])
      expect(
        await rejectionCode(
          () => sql`UPDATE web_access_event SET detail = 'category:adult' WHERE user_subject = 'legacy'`,
        ),
      ).toEqual({ code: "23514", constraint: "web_access_event_detail_check" })
      expect(
        await rejectionCode(() => sql`UPDATE web_access_event SET category_id = 'adult' WHERE detail = 'policy'`),
      ).toEqual({ code: "23514", constraint: "web_access_event_category_id_check" })
      await applyMigration(sql, detailSplitRollback)
      const packed = await sql`
        SELECT detail FROM web_access_event WHERE user_subject = 'legacy' AND detail LIKE '%category:%' ORDER BY detail
      `
      expect(packed.map((row) => row.detail)).toEqual(["category:adult", "client_reported:category:gambling"])
      await applyMigration(sql, detailSplitMigration)
      await sql`DELETE FROM web_access_event WHERE user_subject = 'legacy'`

      await sql`UPDATE web_search_policy SET enforcement = 'observe', record_search_terms = true WHERE tenant_id = ${tenantA}`
      expect(
        await rejectionCode(() => sql`UPDATE web_search_policy SET enforcement = 'off' WHERE tenant_id = ${tenantA}`),
      ).toEqual({ code: "23514", constraint: "web_search_policy_enforcement_check" })

      const [index] = await sql`
        SELECT indexdef FROM pg_indexes WHERE indexname = 'web_access_event_tenant_time_idx'
      `
      expect(index?.indexdef).toContain("(tenant_id, occurred_at DESC)")

      const [rls] = await sql`
        SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'web_access_event'
      `
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })

      const insertRaw = (column: string, value: unknown) =>
        sql.unsafe(
          `INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome, ${column})
           VALUES ($1, now(), 'u', 'search', 'allowed', $2)`,
          [tenantA, value as string],
        )
      expect(
        await rejectionCode(
          () => sql`INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome)
                    VALUES (${tenantA}, now(), 'u', 'download', 'allowed')`,
        ),
      ).toEqual({ code: "23514", constraint: "web_access_event_kind_check" })
      expect(
        await rejectionCode(
          () => sql`INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome)
                    VALUES (${tenantA}, now(), 'u', 'search', 'maybe')`,
        ),
      ).toEqual({ code: "23514", constraint: "web_access_event_outcome_check" })
      expect(await rejectionCode(() => insertRaw("category", "images"))).toEqual({
        code: "23514",
        constraint: "web_access_event_category_check",
      })
      expect(await rejectionCode(() => insertRaw("query", "q".repeat(501)))).toEqual({
        code: "23514",
        constraint: "web_access_event_lengths_check",
      })
      expect(await rejectionCode(() => insertRaw("result_count", "-1"))).toEqual({
        code: "23514",
        constraint: "web_access_event_counts_check",
      })

      const database = drizzle(sql)
      const now = new Date("2026-09-26T12:00:00.000Z")
      await sql`
        INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome, host)
        VALUES
          (${tenantA}, ${"2026-06-01T00:00:00.000Z"}::timestamptz, 'old-a', 'fetch', 'blocked', 'old-a.example'),
          (${tenantB}, ${"2026-06-01T00:00:00.000Z"}::timestamptz, 'old-b', 'fetch', 'blocked', 'old-b.example')
      `

      await insertWebAccessEventsWithRetention(
        database,
        tenantA,
        [
          event(),
          event({ occurredAt: "2026-09-26T02:00:00.000Z", kind: "fetch", outcome: "would_block", detail: "policy" }),
          event({ occurredAt: "2026-09-26T03:00:00.000Z", kind: "fetch", outcome: "blocked" }),
        ],
        now,
      )
      const afterTenantAInsert = await sql`SELECT user_subject FROM web_access_event WHERE user_subject LIKE 'old-%'`
      expect(afterTenantAInsert.map((row) => row.user_subject)).toEqual(["old-b"])

      await insertWebAccessEventsWithRetention(database, tenantB, [event({ userSubject: "user-b" })], now)

      const subjects = await sql`SELECT tenant_id, user_subject FROM web_access_event ORDER BY user_subject`
      expect(subjects.map((row) => `${row.tenant_id === tenantA ? "A" : "B"}:${row.user_subject}`)).toEqual([
        "A:user-1",
        "A:user-1",
        "A:user-1",
        "B:user-b",
      ])

      const firstPage = await selectWebAccessEventsPage(database, tenantA, { limit: 2 }, now)
      expect(await countWebAccessEvents(database, tenantA, {}, now)).toEqual({ total: 3, totalCapped: false })
      expect(firstPage.data.map((row) => row.occurredAt)).toEqual([
        "2026-09-26T03:00:00.000Z",
        "2026-09-26T02:00:00.000Z",
      ])
      expect(firstPage.nextCursor).not.toBeNull()
      const secondPage = await selectWebAccessEventsPage(
        database,
        tenantA,
        { limit: 2, cursor: firstPage.nextCursor ?? undefined },
        now,
      )
      expect(secondPage.data.map((row) => row.occurredAt)).toEqual(["2026-09-26T01:00:00.000Z"])
      expect(secondPage.nextCursor).toBeNull()

      const filter = { kind: "fetch", outcome: "would_block" } as const
      const filtered = await selectWebAccessEventsPage(database, tenantA, { limit: 25, ...filter }, now)
      expect(await countWebAccessEvents(database, tenantA, filter, now)).toEqual({ total: 1, totalCapped: false })
      expect(filtered.data[0]?.detail).toBe("policy")

      const tenantBPage = await selectWebAccessEventsPage(database, tenantB, { limit: 25 }, now)
      expect(tenantBPage.data.map((row) => row.userSubject)).toEqual(["user-b"])

      await sql.unsafe(`GRANT USAGE ON SCHEMA public TO "${appRole}"`)
      await sql.unsafe(`GRANT SELECT, INSERT, DELETE ON web_access_event TO "${appRole}"`)
      await sql.unsafe(`GRANT EXECUTE ON FUNCTION ellmgate_tenant_rls_check(uuid) TO "${appRole}"`)

      const visibleToA = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        await tx`SELECT set_config('app.tenant_id', ${tenantA}, true)`
        return tx`SELECT DISTINCT tenant_id FROM web_access_event`
      })
      expect(visibleToA.map((row) => row.tenant_id)).toEqual([tenantA])

      const crossTenantWrite = await rejectionCode(() =>
        sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
          await tx`SELECT set_config('app.tenant_id', ${tenantA}, true)`
          await tx`INSERT INTO web_access_event (tenant_id, occurred_at, user_subject, kind, outcome)
                   VALUES (${tenantB}, now(), 'intruder', 'search', 'allowed')`
        }),
      )
      expect(crossTenantWrite.code).toBe("42501")

      const withoutTenant = await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
        return tx`SELECT count(*)::int AS rows FROM web_access_event`
      })
      expect(withoutTenant[0]?.rows).toBe(0)
    } finally {
      await sql.end()
    }
  }, 60_000)
})
