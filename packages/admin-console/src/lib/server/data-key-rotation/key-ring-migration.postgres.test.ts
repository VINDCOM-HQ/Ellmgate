import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import * as actualEnv from "#runtime-env"
import { parseMigrationStatements } from "../../../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"
import { LEGACY_KEY_VERSION } from "../envelope"
import { sealedKeyVersion } from "../tenant-seal"
import { insertTenantAndUser } from "./families.test-fixture"

const ENCRYPTION_KEY = randomBytes(32).toString("hex")
const RING_MIGRATION = "0282_tenant_data_key_ring"
const RING_MIGRATION_NUMBER = 282
const AFTER_RING = ["0283_console_instance", "0284_tenant_data_key_rotation_cancel"]

function migrationNumber(file: string): number {
  return Number(/^(\d+)_/.exec(file)?.[1] ?? Number.NaN)
}
const MIGRATIONS = join(import.meta.dir, "..", "..", "..", "..", "migrations")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY }),
}))

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[key-ring-migration.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

describe.skipIf(!available)("tenant data key ring migration 0282 (real PostgreSQL)", () => {
  let scratch: ScratchDatabase | undefined

  const sql = () => {
    if (!scratch) throw new Error("scratch database is not ready")
    return scratch.sql
  }

  async function apply(file: string): Promise<void> {
    const content = await readFile(join(MIGRATIONS, file), "utf8")
    await sql().begin(async (tx) => {
      for (const statement of parseMigrationStatements(content)) await tx.unsafe(statement)
    })
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(
      scratchDatabaseName("key_ring_migration"),
      (file) => migrationNumber(file) < RING_MIGRATION_NUMBER,
    )
    await scratch.migrate()
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratch.url)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("seals and opens on the legacy key before 0282, adopts that key as version 1, and rolls back only before a rotation", async () => {
    const { tenantId, userId } = await insertTenantAndUser(sql(), "ring-migration")
    const fields = await import("../secret-fields")
    const ring = await import("../tenant-dek")
    const { tenantDataKeyRingStatus } = await import("./status")

    expect(await ring.tenantKeyRingReady()).toBe(false)
    const sealed = await fields.encryptTenantField({ apiKey: "before-0282" }, tenantId, "llm_config.provider_config")
    expect(sealed).not.toMatch(/^ek1:k[0-9]+:/)
    expect(sealedKeyVersion(sealed)).toBe(LEGACY_KEY_VERSION)
    expect(await fields.readTenantField(sealed, tenantId, null, "llm_config.provider_config")).toEqual({
      apiKey: "before-0282",
    })
    expect(await ring.getTenantDek(tenantId)).toHaveLength(64)
    expect(await tenantDataKeyRingStatus(tenantId)).toEqual({ activeVersion: null, rotation: null })

    await apply(`${RING_MIGRATION}.sql`)
    ring.clearTenantDekCache()
    expect(await ring.tenantKeyRingReady()).toBe(true)
    expect(
      await sql()`SELECT "version", "state" FROM "tenant_data_key_version" WHERE "tenant_id" = ${tenantId}`,
    ).toEqual([{ version: 1, state: "active" }])
    expect(await fields.readTenantField(sealed, tenantId, null, "llm_config.provider_config")).toEqual({
      apiKey: "before-0282",
    })

    await apply(`rollback/${RING_MIGRATION}.down.sql`)
    expect(await sql()`SELECT to_regclass('tenant_data_key_version') AS t`).toEqual([{ t: null }])
    await apply(`${RING_MIGRATION}.sql`)
    for (const later of AFTER_RING) await apply(`${later}.sql`)

    const { startTenantDataKeyRotation } = await import("./start")
    await startTenantDataKeyRotation(tenantId, userId)
    await expect(apply(`rollback/${RING_MIGRATION}.down.sql`)).rejects.toThrow(/rollback refused/)
    expect(
      await sql()`SELECT "version" FROM "tenant_data_key_version" WHERE "tenant_id" = ${tenantId} ORDER BY "version"`,
    ).toEqual([{ version: 1 }, { version: 2 }])
  })
})
