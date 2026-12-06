import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const TEST_URL = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0200_token_usage_daily_nulls_not_distinct"
const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "a0000000-0000-4000-8000-0000000000ff"

function assertThrowawayDatabase(url: string): void {
  const parsed = new URL(url)
  const name = parsed.pathname.replace(/^\//, "")
  if (!name.includes("test")) throw new Error("refusing to run: database name must contain 'test'")
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("refusing to run: host must be local")
}

async function indexShape(sql: Sql): Promise<{ nnd: boolean; columns: number } | null> {
  const rows = await sql`
    SELECT i.indnullsnotdistinct AS nnd, i.indnatts AS columns
    FROM pg_index i
    WHERE i.indexrelid = to_regclass('public.token_usage_daily_unique_idx')
  `
  const row = rows[0]
  return row ? { nnd: Boolean(row.nnd), columns: Number(row.columns) } : null
}

async function applyFile(sql: Sql, path: string): Promise<void> {
  const content = await readFile(path, "utf-8")
  for (const statement of parseMigrationStatements(content)) {
    await sql.unsafe(statement)
  }
}

async function seedPre0200State(sql: Sql): Promise<void> {
  await sql`DELETE FROM "token_usage_daily"`
  await sql`DROP INDEX IF EXISTS "token_usage_daily_unique_idx"`
  await sql`
    CREATE UNIQUE INDEX "token_usage_daily_unique_idx" ON "token_usage_daily"
      ("tenant_id", "user_id", "agent_id", "department_id", "date", "model", "provider")
  `
  for (const [input, cost, requests, updatedAt] of [
    [100, 10, 1, "2026-10-01T01:00:00Z"],
    [200, 20, 2, "2026-10-01T03:00:00Z"],
    [300, 30, 3, "2026-10-01T02:00:00Z"],
  ] as const) {
    await sql`
      INSERT INTO "token_usage_daily"
        ("tenant_id", "user_id", "agent_id", "department_id", "date", "model", "provider",
         "input_tokens", "output_tokens", "cost_micro_cents", "request_count", "updated_at")
      VALUES (${TENANT}, NULL, NULL, NULL, '2026-10-01', 'gpt-x', 'openai',
              ${input}, 1, ${cost}, ${requests}, ${updatedAt})
    `
  }
  await sql`
    INSERT INTO "token_usage_daily"
      ("tenant_id", "user_id", "agent_id", "department_id", "date", "model", "provider",
       "input_tokens", "output_tokens", "cost_micro_cents", "request_count")
    VALUES (${TENANT}, NULL, NULL, NULL, '2026-10-02', 'gpt-x', 'openai', 7, 0, 0, 1),
           (${FOREIGN_TENANT}, NULL, NULL, NULL, '2026-10-01', 'gpt-x', 'openai', 9, 0, 0, 1)
  `
  await sql`DELETE FROM "__migrations" WHERE "name" = ${MIGRATION}`
}

describe.skipIf(!TEST_URL)("migration 0200 token_usage_daily NULLS NOT DISTINCT (throwaway Postgres)", () => {
  let sql: Sql

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    sql = postgres(TEST_URL!, { max: 1, onnotice: () => {} })
    await runMigrations(sql, { migrationsDir: resolveMigrationsDir(APP_ROOT) })
    for (const [id, slug] of [
      [TENANT, "test-tenant"],
      [FOREIGN_TENANT, "foreign-tenant"],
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
      await sql`DELETE FROM "tenant" WHERE "id" IN (${TENANT}, ${FOREIGN_TENANT})`
      await sql.end()
    }
  })

  it(
    "dedupes NULL-keyed rows, keeps foreign-tenant rows apart and installs the index through the real runner",
    async () => {
      await seedPre0200State(sql)

      const result = await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })

      expect(result.pendingApplied).toEqual([MIGRATION])
      expect(await indexShape(sql)).toEqual({ nnd: true, columns: 7 })

      const rows = await sql`
      SELECT "tenant_id", "date"::text AS date, "input_tokens", "cost_micro_cents", "request_count"
      FROM "token_usage_daily" ORDER BY "tenant_id", "date"
    `
      expect(
        rows.map((row) => ({
          ...row,
          input_tokens: Number(row.input_tokens),
          cost_micro_cents: Number(row.cost_micro_cents),
        })),
      ).toEqual([
        { tenant_id: TENANT, date: "2026-10-01", input_tokens: 600, cost_micro_cents: 60, request_count: 6 },
        { tenant_id: TENANT, date: "2026-10-02", input_tokens: 7, cost_micro_cents: 0, request_count: 1 },
        { tenant_id: FOREIGN_TENANT, date: "2026-10-01", input_tokens: 9, cost_micro_cents: 0, request_count: 1 },
      ])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "is a no-op on the next boot",
    async () => {
      const before = await sql`SELECT count(*)::int AS n, sum("input_tokens")::bigint AS total FROM "token_usage_daily"`
      await runMigrations(sql, {
        migrationsDir: resolveMigrationsDir(APP_ROOT),
        ensurePgvector: false,
      })
      await applyFile(sql, join(resolveMigrationsDir(APP_ROOT), `${MIGRATION}.sql`))
      const after = await sql`SELECT count(*)::int AS n, sum("input_tokens")::bigint AS total FROM "token_usage_daily"`
      expect(after[0]).toEqual(before[0])
      expect(await indexShape(sql)).toEqual({ nnd: true, columns: 7 })
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it("makes ON CONFLICT merge NULL-keyed rows instead of inserting duplicates", async () => {
    await sql`
      INSERT INTO "token_usage_daily"
        ("tenant_id", "user_id", "agent_id", "department_id", "date", "model", "provider", "input_tokens", "request_count")
      VALUES (${TENANT}, NULL, NULL, NULL, '2026-10-01', 'gpt-x', 'openai', 5, 1)
      ON CONFLICT ("tenant_id", "user_id", "agent_id", "department_id", "date", "model", "provider")
      DO UPDATE SET "input_tokens" = "token_usage_daily"."input_tokens" + EXCLUDED."input_tokens"
    `
    const rows = await sql`
      SELECT "input_tokens" FROM "token_usage_daily"
      WHERE "tenant_id" = ${TENANT} AND "date" = '2026-10-01'
    `
    expect(rows.map((row) => Number(row.input_tokens))).toEqual([605])
  })

  it("rolls back to the plain index and forgets the migration", async () => {
    await applyFile(sql, join(resolveMigrationsDir(APP_ROOT), "rollback", `${MIGRATION}.down.sql`))
    expect(await indexShape(sql)).toEqual({ nnd: false, columns: 7 })
    const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
    expect(tracked).toHaveLength(0)

    await applyFile(sql, join(resolveMigrationsDir(APP_ROOT), `${MIGRATION}.sql`))
    expect(await indexShape(sql)).toEqual({ nnd: true, columns: 7 })
  })
})
