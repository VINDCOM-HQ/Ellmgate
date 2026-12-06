import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  SQL_MANAGED_TABLES,
  describeDeclaredSchema,
  diffSchemaShapes,
  introspectDatabase,
  loadDeclaredSchemaModules,
} from "../../scripts/schema-drift"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../lib/server/scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../lib/server/pg-test-timeouts.test-fixture"

const available = await scratchPostgresAvailable()
if (!available && process.env.ELLMGATE_REQUIRE_SCHEMA_DRIFT_DB_TEST === "1") {
  throw new Error("Schema drift PostgreSQL proof requires a reachable local test DATABASE_URL")
}
if (!available) console.warn("[schema-drift.postgres] skipped — needs a reachable local test DATABASE_URL")

describe.skipIf(!available)("Drizzle schema matches the database the SQL migrations build", () => {
  let scratch: ScratchDatabase | undefined

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("schema_drift"), () => true)
    await scratch.migrate()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  const declared = async () => describeDeclaredSchema(await loadDeclaredSchemaModules())

  test("every declared table, column, key, index and enum exists exactly as the migrations create it", async () => {
    const actual = await introspectDatabase(scratch!.sql)
    expect(diffSchemaShapes(await declared(), actual, SQL_MANAGED_TABLES)).toEqual([])
  })

  test("a column added outside the migrations is reported, so the proof cannot pass vacuously", async () => {
    await scratch!.sql.unsafe('ALTER TABLE "tenant" ADD COLUMN "drift_probe" text')
    await scratch!.sql.unsafe('ALTER TABLE "tenant" ALTER COLUMN "slug" DROP NOT NULL')
    try {
      const drift = diffSchemaShapes(await declared(), await introspectDatabase(scratch!.sql), SQL_MANAGED_TABLES)
      expect(drift).toContain("column tenant.drift_probe: present in the migrated database but not declared in Drizzle")
      expect(drift).toContain("column tenant.slug: NOT NULL in Drizzle but nullable in the migrated database")
    } finally {
      await scratch!.sql.unsafe('ALTER TABLE "tenant" DROP COLUMN "drift_probe"')
      await scratch!.sql.unsafe('ALTER TABLE "tenant" ALTER COLUMN "slug" SET NOT NULL')
    }
  })
})
