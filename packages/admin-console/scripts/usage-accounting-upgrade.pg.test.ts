import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import postgres from "postgres"
import { parseMigrationStatements, resolveMigrationsDir, runMigrations } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const URL_VALUE = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const NAME = "0212_usage_accounting_reservations"
const TENANT = "a0000000-0000-4000-8000-0000000000a1"
const USER = "b0000000-0000-4000-8000-0000000000b1"

describe.skipIf(!URL_VALUE)("automatic accounting migration clean install and upgrade", () => {
  let sql: postgres.Sql
  let scratch: ScratchDir | undefined
  let directory = ""
  let migration: string
  beforeAll(async () => {
    const url = new URL(URL_VALUE!)
    if (
      !url.pathname.includes("test") ||
      !["localhost", "127.0.0.1"].includes(url.hostname) ||
      process.env.DATABASE_URL !== URL_VALUE
    )
      throw new Error("Throwaway local database required")
    sql = postgres(URL_VALUE!, { max: 1, onnotice: () => {} })
    await runMigrations(sql, { migrationsDir: resolveMigrationsDir(APP_ROOT) })
    scratch = await createScratchDir("ellmgate-accounting-migration")
    directory = scratch.path
    migration = await readFile(join(import.meta.dir, `../migrations/${NAME}.sql`), "utf8")
    await writeFile(join(directory, `${NAME}.sql`), migration)
  }, MIGRATION_CHAIN_TIMEOUT_MS)
  afterAll(async () => {
    if (sql) await sql`DELETE FROM "tenant" WHERE "id" = ${TENANT}`
    await sql?.end()
    await removeScratchDir(scratch)
  })

  it(
    "tracks the clean install, upgrades existing rows, and resumes safely without resetting live accounting",
    async () => {
      const [installed] = await sql`SELECT count(*)::int AS n FROM __migrations WHERE name = ${NAME}`
      expect(installed!.n).toBe(1)
      const [table] =
        await sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'token_limit_reservation'::regclass`
      expect(table).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true })

      await sql.unsafe(await readFile(join(import.meta.dir, `../migrations/rollback/${NAME}.down.sql`), "utf8"))
      await sql`DELETE FROM __migrations WHERE name = ${NAME}`
      await sql`INSERT INTO tenant(id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${TENANT}, 'Migration', 'migration-test', ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()}) ON CONFLICT DO NOTHING`
      await sql`INSERT INTO "user"(id, tenant_id, entra_object_id, idp_user_id, email, display_name) VALUES (${USER}, ${TENANT}, ${USER}, ${USER}, 'migration@example.com', 'Migration') ON CONFLICT DO NOTHING`
      const dailyId = crypto.randomUUID()
      const eventId = crypto.randomUUID()
      await sql`INSERT INTO token_usage_daily(id, tenant_id, user_id, date, model, provider, input_tokens, request_count, cost_micro_cents) VALUES (${dailyId}, ${TENANT}, ${USER}, '2026-10-01', 'migration-model', 'migration-provider', 300, 3, 12345)`
      await sql`INSERT INTO token_usage_event(id, tenant_id, user_id, event_time, model, provider, input_tokens, cost_micro_cents) VALUES (${eventId}, ${TENANT}, ${USER}, '2026-10-01T00:00:00Z', 'migration-model', 'migration-provider', 300, 12345)`

      const statements = parseMigrationStatements(migration)
      for (const statement of statements.slice(0, 5)) await sql.unsafe(statement)
      const [backfill] =
        await sql`SELECT unpriced_request_count, estimated_request_count FROM token_usage_daily WHERE id = ${dailyId}`
      expect(backfill).toEqual({ unpriced_request_count: 3, estimated_request_count: 3 })
      await sql`UPDATE token_usage_daily SET request_count = 4, unpriced_request_count = 3 WHERE id = ${dailyId}`

      const resumed = await runMigrations(sql, { migrationsDir: directory, ensurePgvector: false })
      expect(resumed.pendingApplied).toEqual([NAME])
      const [preserved] =
        await sql`SELECT input_tokens, request_count, cost_micro_cents, unpriced_request_count FROM token_usage_daily WHERE id = ${dailyId}`
      expect(Number(preserved!.input_tokens)).toBe(300)
      expect(Number(preserved!.cost_micro_cents)).toBe(12345)
      expect(preserved!.request_count).toBe(4)
      expect(preserved!.unpriced_request_count).toBe(3)
      const [legacy] = await sql`SELECT pricing_status, cost_micro_cents FROM token_usage_event WHERE id = ${eventId}`
      expect(legacy!.pricing_status).toBe("legacy")
      expect(Number(legacy!.cost_micro_cents)).toBe(12345)

      const replay = await runMigrations(sql, {
        migrationsDir: directory,
        ensurePgvector: false,
      })
      expect(replay.pendingApplied).toEqual([])
      const [afterRestart] =
        await sql`SELECT unpriced_request_count, request_count FROM token_usage_daily WHERE id = ${dailyId}`
      expect(afterRestart).toEqual({ unpriced_request_count: 3, request_count: 4 })
      const [tracked] = await sql`SELECT count(*)::int AS n FROM __migrations WHERE name = ${NAME}`
      expect(tracked!.n).toBe(1)
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
