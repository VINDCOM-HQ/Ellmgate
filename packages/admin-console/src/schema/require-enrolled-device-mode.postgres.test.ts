import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseMigrationStatements, runMigrations, type Sql } from "../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../lib/server/scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../lib/server/pg-test-timeouts.test-fixture"

const MIGRATION = "0228_require_enrolled_device_mode"
const DROP = "0258_tenant_drop_require_enrolled_device"
const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url))
const MARKER = "require-enrolled-device-mode-suite"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[require-enrolled-device-mode.postgres] skipped — needs a reachable local test DATABASE_URL")

async function applyFile(sql: Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(await readFile(path, "utf-8"))) await sql.unsafe(statement)
}

async function rollbacksAfter(name: string): Promise<string[]> {
  const later = (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith(".sql") && file > `${name}.sql`)
    .map((file) => file.replace(/\.sql$/, ""))
    .sort()
    .reverse()
  return later.map((file) => join(MIGRATIONS_DIR, "rollback", `${file}.down.sql`))
}

async function boot(scratch: ScratchDatabase) {
  return runMigrations(scratch.sql, { migrationsDir: MIGRATIONS_DIR, logPrefix: "[test]" })
}

async function insertTenant(sql: Sql, columns: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID()
  await sql`
    INSERT INTO "tenant" ${sql({
      id,
      name: MARKER,
      slug: `${MARKER}-${id}`,
      entra_directory_id: id,
      idp_directory_id: id,
      audit_signing_key_enc: await testAuditSigningKeyEnc(),
      ...columns,
    })}
  `
  return id
}

async function row(sql: Sql, id: string): Promise<Record<string, unknown>> {
  const [found] = await sql`SELECT * FROM "tenant" WHERE "id" = ${id}`
  return found ?? {}
}

async function mode(sql: Sql, id: string): Promise<string | null> {
  return ((await row(sql, id)).require_enrolled_device_mode as string | undefined) ?? null
}

async function sqlState(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code) return code
    throw error
  }
}

async function hasColumn(sql: Sql, column: string): Promise<boolean> {
  const found = await sql`
    SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant' AND column_name = ${column}
  `
  return found.length > 0
}

async function hasTrigger(sql: Sql): Promise<boolean> {
  const found = await sql`
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.tenant'::regclass AND tgname = 'tenant_require_enrolled_device_mode_sync'
  `
  return found.length > 0
}

describe.skipIf(!available)("Require enrolled device mode column", () => {
  let scratch: ScratchDatabase | undefined
  let sql: Sql
  let enforced = ""
  let relaxed = ""

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("enrolled_mode"), (file) => file < `${MIGRATION}.sql`)
    await scratch.migrate()
    sql = scratch.sql
    enforced = await insertTenant(sql, { require_enrolled_device: true })
    relaxed = await insertTenant(sql)
    await boot(scratch)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("backfills the mode from the old boolean and then drops the boolean", async () => {
    expect(await mode(sql, enforced)).toBe("enforce")
    expect(await mode(sql, relaxed)).toBe("off")
    expect(await hasColumn(sql, "require_enrolled_device")).toBe(false)
    expect(await hasTrigger(sql)).toBe(false)
    expect(await sql`SELECT 1 FROM pg_proc WHERE proname = 'tenant_require_enrolled_device_mode_sync'`).toHaveLength(0)
    for (const name of [MIGRATION, DROP]) {
      expect(await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${name}`).toHaveLength(1)
    }
  })

  test("a new tenant defaults to off", async () => {
    expect(await mode(sql, await insertTenant(sql))).toBe("off")
  })

  test("only off, report and enforce are accepted", async () => {
    const id = await insertTenant(sql)
    for (const value of ["off", "report", "enforce"]) {
      await sql`UPDATE "tenant" SET "require_enrolled_device_mode" = ${value} WHERE "id" = ${id}`
      expect(await mode(sql, id)).toBe(value)
    }
    expect(
      await sqlState(() => sql`UPDATE "tenant" SET "require_enrolled_device_mode" = 'audit' WHERE "id" = ${id}`),
    ).toBe("23514")
    expect(
      await sqlState(() => sql`UPDATE "tenant" SET "require_enrolled_device_mode" = NULL WHERE "id" = ${id}`),
    ).toBe("23502")
  })

  test(
    "a second boot changes nothing",
    async () => {
      const id = await insertTenant(sql, { require_enrolled_device_mode: "report" })
      for (let attempt = 0; attempt < 2; attempt += 1) expect((await boot(scratch!)).pendingApplied).toEqual([])
      expect(await mode(sql, id)).toBe("report")
      expect(await mode(sql, enforced)).toBe("enforce")
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test(
    "rolling back the drop restores a boolean true exactly in enforce, and the next boot drops it again",
    async () => {
      const reporting = await insertTenant(sql, { require_enrolled_device_mode: "report" })
      for (const path of await rollbacksAfter(DROP)) await applyFile(sql, path)
      await applyFile(sql, join(MIGRATIONS_DIR, "rollback", `${DROP}.down.sql`))
      expect(await hasTrigger(sql)).toBe(true)
      expect((await row(sql, enforced)).require_enrolled_device).toBe(true)
      expect((await row(sql, reporting)).require_enrolled_device).toBe(false)
      expect(await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${DROP}`).toHaveLength(0)

      const result = await boot(scratch!)
      expect(result.pendingApplied[0]).toBe(DROP)
      expect(await hasColumn(sql, "require_enrolled_device")).toBe(false)
      expect(await mode(sql, enforced)).toBe("enforce")
      expect(await mode(sql, reporting)).toBe("report")
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
