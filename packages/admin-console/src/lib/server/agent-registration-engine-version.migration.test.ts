import { afterAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const MIGRATION = "0248_agent_registration_engine_version"
const SCRATCH_DB = `admin_console_test_engine_version_${randomBytes(6).toString("hex")}`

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

async function engineVersionColumn(
  sql: postgres.Sql,
): Promise<{ present: boolean; length: number | null; tracked: boolean }> {
  const [column] = await sql`
    SELECT character_maximum_length AS length FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'agent_registration' AND column_name = 'engine_version'
  `
  const tracked = await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`
  return {
    present: column !== undefined,
    length: column ? Number(column.length) : null,
    tracked: tracked.length > 0,
  }
}

async function dropScratchDatabase(): Promise<void> {
  const admin = postgres(urlForDatabase("postgres"), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)(`${MIGRATION} on a throwaway Postgres`, () => {
  afterAll(async () => {
    if (available) await dropScratchDatabase()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test(
    "applies on boot, is idempotent, rolls back cleanly and re-applies",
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
        const applied = { present: true, length: 64, tracked: true }
        expect(await engineVersionColumn(inspector)).toEqual(applied)

        for (const statement of statementsOf(forwardPath)) await inspector.unsafe(statement)
        expect(await engineVersionColumn(inspector)).toEqual(applied)

        for (const statement of statementsOf(rollbackPath)) await inspector.unsafe(statement)
        expect(await engineVersionColumn(inspector)).toEqual({ present: false, length: null, tracked: false })

        for (const statement of statementsOf(rollbackPath)) await inspector.unsafe(statement)

        await runAutoMigrations()
        expect(await engineVersionColumn(inspector)).toEqual(applied)
      } finally {
        await inspector.end()
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
