import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements } from "../../scripts/run-migrations"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const baseMigration = join(migrationsDir, "0008_add-web-search-policy.sql")
const backendMigration = join(migrationsDir, "0187_web_search_backend.sql")
const removalMigration = join(migrationsDir, "0191_remove_web_search_backend.sql")
const removalRollback = join(migrationsDir, "rollback/0191_remove_web_search_backend.down.sql")
const scratchDatabase = `admin_console_test_web_search_backend_${randomBytes(6).toString("hex")}`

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

const available = existsSync(removalMigration) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_WEB_SEARCH_DB_TEST === "1") {
  throw new Error("Web search backend removal PostgreSQL proof requires a reachable test DATABASE_URL")
}

if (!available) {
  console.warn("[web-search-backend.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function applyMigration(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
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

async function backendColumns(sql: postgres.Sql): Promise<Array<Record<string, unknown>>> {
  const columns = await sql`
    SELECT column_name, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_name = 'web_search_policy' AND column_name IN ('search_backend', 'searxng_url')
    ORDER BY column_name
  `
  return columns.map((column) => ({ ...column }))
}

async function backendConstraintCount(sql: postgres.Sql): Promise<number> {
  const constraints = await sql`
    SELECT conname FROM pg_constraint WHERE conname = 'web_search_policy_search_backend_check'
  `
  return constraints.length
}

describe.skipIf(!available)("0191 removes the web search backend choice — real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, 30_000)

  test("drops the columns and constraint after 0187, keeps the policies, applies twice and rolls back", async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await admin.end()
    }

    const sql = postgres(databaseUrl(scratchDatabase), { max: 1, onnotice: () => {} })
    try {
      await sql`CREATE TABLE "tenant" ("id" uuid PRIMARY KEY)`
      await applyMigration(sql, baseMigration)
      await applyMigration(sql, backendMigration)
      expect(await backendConstraintCount(sql)).toBe(1)

      const nativeTenant = randomUUID()
      const searxngTenant = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${nativeTenant}), (${searxngTenant})`
      await sql`
        INSERT INTO web_search_policy (tenant_id, blocked_domains)
        VALUES (${nativeTenant}, '["example.com"]'::jsonb)
      `
      await sql`
        INSERT INTO web_search_policy (tenant_id, mode, search_backend, searxng_url)
        VALUES (${searxngTenant}, 'allowlist', 'searxng', 'http://searxng.internal:8080')
      `

      await applyMigration(sql, removalMigration)
      await applyMigration(sql, removalMigration)

      expect(await backendColumns(sql)).toEqual([])
      expect(await backendConstraintCount(sql)).toBe(0)

      const kept = await sql`
        SELECT tenant_id, mode, blocked_domains FROM web_search_policy ORDER BY mode
      `
      expect(kept.map((row) => ({ ...row }))).toEqual([
        { tenant_id: searxngTenant, mode: "allowlist", blocked_domains: [] },
        { tenant_id: nativeTenant, mode: "blocklist", blocked_domains: ["example.com"] },
      ])

      const laterTenant = randomUUID()
      await sql`INSERT INTO tenant (id) VALUES (${laterTenant})`
      await sql`INSERT INTO web_search_policy (tenant_id) VALUES (${laterTenant})`

      await sql`CREATE TABLE IF NOT EXISTS "__migrations" ("name" text PRIMARY KEY)`
      await sql`INSERT INTO "__migrations" ("name") VALUES ('0191_remove_web_search_backend')`
      await applyMigration(sql, removalRollback)
      await applyMigration(sql, removalRollback)

      expect(await backendColumns(sql)).toEqual([
        { column_name: "search_backend", is_nullable: "NO", column_default: "'native'::character varying" },
        { column_name: "searxng_url", is_nullable: "YES", column_default: null },
      ])
      expect(await backendConstraintCount(sql)).toBe(1)
      const recorded = await sql`SELECT name FROM "__migrations" WHERE name = '0191_remove_web_search_backend'`
      expect(recorded).toHaveLength(0)
      const restored = await sql`SELECT DISTINCT search_backend, searxng_url FROM web_search_policy`
      expect(restored.map((row) => ({ ...row }))).toEqual([{ search_backend: "native", searxng_url: null }])
      expect(
        await rejectionCode(
          () => sql`UPDATE web_search_policy SET search_backend = 'byo' WHERE tenant_id = ${laterTenant}`,
        ),
      ).toEqual({ code: "23514", constraint: "web_search_policy_search_backend_check" })

      await applyMigration(sql, removalMigration)
      expect(await backendColumns(sql)).toEqual([])
      expect(await backendConstraintCount(sql)).toBe(0)
    } finally {
      await sql.end()
    }
  }, 60_000)
})
