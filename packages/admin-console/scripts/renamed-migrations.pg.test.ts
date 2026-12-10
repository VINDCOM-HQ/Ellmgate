import { afterAll, describe, expect, it } from "bun:test"
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { migrationNumber, RENAMED_MIGRATIONS, resolveMigrationsDir, runMigrations, type Sql } from "./run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../src/lib/server/scratch-postgres.test-fixture"
import {
  MIGRATION_CHAIN_TIMEOUT_MS,
  SCRATCH_TEARDOWN_TIMEOUT_MS,
} from "../src/lib/server/pg-test-timeouts.test-fixture"

const APP_ROOT = join(import.meta.dir, "..")
const COMMUNITY_DIR = resolveMigrationsDir(APP_ROOT)
const RENAMED = "0133_retired_v05_schema"
const EARLIER_NAME = `${migrationNumber(RENAMED)}_earlier_recorded_name`
const available = await scratchPostgresAvailable()

if (!available) console.warn("[renamed-migrations.pg] skipped — needs a reachable local test DATABASE_URL")

const fixtures = createScratchDirSync("renamed-mig-pg-")
const scratches: ScratchDatabase[] = []

afterAll(async () => {
  for (const scratch of scratches) await scratch.drop()
  removeScratchDirSync(fixtures)
}, SCRATCH_TEARDOWN_TIMEOUT_MS)

async function freshScratch(label: string): Promise<ScratchDatabase> {
  const scratch = await createScratchDatabase(scratchDatabaseName(label), () => false)
  scratches.push(scratch)
  return scratch
}

function earlierChainDir(): string {
  const dir = join(fixtures.path, "earlier-chain")
  mkdirSync(dir, { recursive: true })
  for (const file of readdirSync(COMMUNITY_DIR).filter((name) => name.endsWith(".sql") && name < `${RENAMED}.sql`)) {
    copyFileSync(join(COMMUNITY_DIR, file), join(dir, file))
  }
  writeFileSync(join(dir, `${EARLIER_NAME}.sql`), "SELECT 1;\n")
  return dir
}

async function ledger(sql: Sql): Promise<string[]> {
  const rows = await sql`SELECT "name" FROM "__migrations" ORDER BY "name"`
  return rows.map((row) => String(row.name))
}

async function schemaShape(sql: Sql): Promise<string[]> {
  const rows = await sql`
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name <> '__migrations'
    ORDER BY table_name, column_name
  `
  return rows.map((row) => `${String(row.table_name)}.${String(row.column_name)}:${String(row.data_type)}`)
}

describe.skipIf(!available)("a renamed Community migration on a throwaway database", () => {
  it("lists the renamed migration", () => {
    expect(RENAMED_MIGRATIONS.has(RENAMED)).toBe(true)
  })

  it(
    "applies the whole chain cleanly from empty and records the new name",
    async () => {
      const scratch = await freshScratch("renamed_fresh")
      const first = await runMigrations(scratch.sql, { migrationsDir: COMMUNITY_DIR, logPrefix: "[test]" })
      expect(first.pendingApplied).toContain(RENAMED)
      const names = await ledger(scratch.sql)
      expect(names).toContain(RENAMED)
      expect(names).not.toContain(EARLIER_NAME)
      const again = await runMigrations(scratch.sql, { migrationsDir: COMMUNITY_DIR, logPrefix: "[test]" })
      expect(again.pendingApplied).toEqual([])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "upgrades a database that recorded the migration under its earlier name without running it again",
    async () => {
      const fresh = await freshScratch("renamed_reference")
      await runMigrations(fresh.sql, { migrationsDir: COMMUNITY_DIR, logPrefix: "[test]" })

      const upgraded = await freshScratch("renamed_upgrade")
      await runMigrations(upgraded.sql, { migrationsDir: earlierChainDir(), logPrefix: "[test]" })
      expect(await ledger(upgraded.sql)).toContain(EARLIER_NAME)

      const result = await runMigrations(upgraded.sql, { migrationsDir: COMMUNITY_DIR, logPrefix: "[test]" })
      expect(result.pendingApplied).not.toContain(RENAMED)
      expect(result.pendingApplied.every((name) => name > RENAMED)).toBe(true)
      const names = await ledger(upgraded.sql)
      expect(names).toContain(EARLIER_NAME)
      expect(names).not.toContain(RENAMED)
      expect(await schemaShape(upgraded.sql)).toEqual(await schemaShape(fresh.sql))

      const again = await runMigrations(upgraded.sql, { migrationsDir: COMMUNITY_DIR, logPrefix: "[test]" })
      expect(again.pendingApplied).toEqual([])
    },
    MIGRATION_CHAIN_TIMEOUT_MS * 2,
  )
})
