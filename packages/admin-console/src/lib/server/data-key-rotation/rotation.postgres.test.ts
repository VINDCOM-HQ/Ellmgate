import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"
import { openEveryCommunityFamily, seedEveryCommunityFamily, type SeededTenant } from "./families.test-fixture"

const keys = { current: randomBytes(32).toString("hex"), previous: undefined as string | undefined }

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY: keys.current, ENCRYPTION_KEY_PREVIOUS: keys.previous }),
}))

const available = await scratchPostgresAvailable()
if (!available) console.warn("[data-key-rotation.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

type Runner = typeof import("./runner")
type Start = typeof import("./start")
type Cancel = typeof import("./cancel")
type Instances = typeof import("../console-instance")
type Families = typeof import("./families")
type Community = typeof import("./community-families")
type Ring = typeof import("../tenant-dek")
type Fields = typeof import("../secret-fields")

describe.skipIf(!available)("tenant data key rotation keeps every sealed field readable (real PostgreSQL)", () => {
  let scratch: ScratchDatabase | undefined
  let runner: Runner
  let start: Start
  let cancel: Cancel
  let instances: Instances
  let families: Families
  let community: Community
  let ring: Ring
  let fields: Fields

  const sql = () => {
    if (!scratch) throw new Error("scratch database is not ready")
    return scratch.sql
  }

  const communityOnly = () =>
    Promise.resolve(families.mergeSealedFieldFamilies(community.COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "absent" }))

  const run = (rotationId: string, options: Parameters<Runner["runDataKeyRotation"]>[1] = {}) =>
    runner.runDataKeyRotation(rotationId, { loadFamilies: communityOnly, batchSize: 2, ...options })

  async function versionRows(tenantId: string) {
    return sql()`SELECT "version", "state", "wrapped_dek" IS NOT NULL AS "has_key" FROM "tenant_data_key_version" WHERE "tenant_id" = ${tenantId} ORDER BY "version"`
  }

  async function rotationRow(rotationId: string) {
    const [row] = await sql()`SELECT * FROM "tenant_data_key_rotation" WHERE "id" = ${rotationId}`
    return row
  }

  async function ciphertextsNotAt(tenantId: string, version: number): Promise<string[]> {
    const pending = await Promise.all(
      community.COMMUNITY_SEALED_FIELD_FAMILIES.map(async (descriptor) => {
        const rows = await sql()`
          SELECT ${sql()(descriptor.column)} AS v FROM ${sql()(descriptor.table)}
          WHERE ${sql()(descriptor.tenantColumn)} = ${tenantId} AND ${sql()(descriptor.column)} IS NOT NULL`
        return rows
          .map((row) => String(row.v))
          .filter(
            (ciphertext) => !ciphertext.startsWith(`ek1:k${version}:`) && !ciphertext.startsWith(`ek2:k${version}:`),
          )
          .map(() => descriptor.family)
      }),
    )
    return pending.flat()
  }

  async function seededFamilies(tenantId: string): Promise<string[]> {
    const seen = await Promise.all(
      community.COMMUNITY_SEALED_FIELD_FAMILIES.map(async (descriptor) => {
        const [row] = await sql()`
          SELECT count(*)::int AS n FROM ${sql()(descriptor.table)}
          WHERE ${sql()(descriptor.tenantColumn)} = ${tenantId} AND ${sql()(descriptor.column)} IS NOT NULL`
        return Number(row?.n) > 0 ? [descriptor.family] : []
      }),
    )
    return seen.flat().sort()
  }

  async function audits(tenantId: string, action: string) {
    return sql()`SELECT "details", "resource_id" FROM "audit_trail" WHERE "tenant_id" = ${tenantId} AND "action" = ${action}`
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("data_key_rotation"), () => true)
    await scratch.migrate()
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratch.url)
    runner = await import("./runner")
    start = await import("./start")
    cancel = await import("./cancel")
    instances = await import("../console-instance")
    families = await import("./families")
    community = await import("./community-families")
    ring = await import("../tenant-dek")
    fields = await import("../secret-fields")
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("seals every registered family, rotates, survives an interrupted job and a restart, then opens every field", async () => {
    const seeded: SeededTenant = await seedEveryCommunityFamily(sql(), "rotation-all", 5)
    const { tenantId, userId } = seeded
    expect(await seededFamilies(tenantId)).toEqual(
      community.COMMUNITY_SEALED_FIELD_FAMILIES.map((descriptor) => descriptor.family).sort(),
    )
    const before = await openEveryCommunityFamily(sql(), seeded)

    const rotation = await start.startTenantDataKeyRotation(tenantId, userId)
    expect(rotation).toMatchObject({ status: "running", fromVersion: 1, toVersion: 2 })
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
    const fresh = await fields.encryptTenantField(
      { token: "written-after-switch" },
      tenantId,
      "declarative_plugin.secrets",
    )
    expect(fresh.startsWith("ek1:k2:")).toBe(true)

    await expect(start.startTenantDataKeyRotation(tenantId, userId)).rejects.toMatchObject({
      status: 409,
      code: "job_in_progress",
      details: { jobId: rotation.id },
    })

    expect(await run(rotation.id, { workerId: "console-a", stopAfterBatches: 3 })).toBe("interrupted")
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
    const halfway = await ciphertextsNotAt(tenantId, 2)
    expect(halfway.length).toBeGreaterThan(0)
    expect(halfway.length).toBeLessThan((await ciphertextsNotAt(tenantId, 3)).length)
    expect(await run(rotation.id, { workerId: "console-b" })).toBe("busy")

    await sql()`UPDATE "tenant_data_key_rotation" SET "lease_expires_at" = now() - interval '1 second' WHERE "id" = ${rotation.id}`
    ring.clearTenantDekCache()
    expect(await run(rotation.id, { workerId: "console-b", quietMs: 3_600_000 })).toBe("waiting")
    expect(await ciphertextsNotAt(tenantId, 2)).toEqual([])
    expect(await versionRows(tenantId)).toEqual([
      { version: 1, state: "retiring", has_key: true },
      { version: 2, state: "active", has_key: true },
    ])
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)

    expect(await run(rotation.id, { workerId: "console-b", quietMs: 0 })).toBe("completed")
    expect(await versionRows(tenantId)).toEqual([
      { version: 1, state: "retired", has_key: false },
      { version: 2, state: "active", has_key: true },
    ])
    const [legacy] =
      await sql()`SELECT "wrapped_dek", "active_version" FROM "tenant_data_key" WHERE "tenant_id" = ${tenantId}`
    expect(legacy).toEqual({ wrapped_dek: ring.RETIRED_WRAPPED_KEY, active_version: 2 })
    await expect(Encryption.decrypt(ring.RETIRED_WRAPPED_KEY, keys.current)).rejects.toThrow()
    expect(await rotationRow(rotation.id)).toMatchObject({ status: "completed", remaining_count: 0, lease_owner: null })
    ring.clearTenantDekCache()
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
    await expect(ring.tenantDataKeyForVersion(tenantId, 1)).rejects.toMatchObject({ reason: "retired" })

    expect((await audits(tenantId, "data_key_rotation_progress")).length).toBeGreaterThan(0)
    const [completed] = await audits(tenantId, "data_key_rotation_completed")
    expect(completed?.resource_id).toBe(rotation.id)
    expect(completed?.details).toMatchObject({ fromVersion: 1, toVersion: 2, retiredVersions: [1] })

    const second = await start.startTenantDataKeyRotation(tenantId, userId)
    expect(second).toMatchObject({ fromVersion: 2, toVersion: 3 })
    const outcomes = await Promise.all([
      run(second.id, { workerId: "console-a", quietMs: 0 }),
      run(second.id, { workerId: "console-b", quietMs: 0 }),
    ])
    expect(outcomes.filter((outcome) => outcome === "completed")).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === "busy")).toHaveLength(1)
    ring.clearTenantDekCache()
    expect(await ciphertextsNotAt(tenantId, 3)).toEqual([])
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
  })

  test("stops a worker whose lease another console has taken before it re-seals anything", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-fenced")
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    const before = await ciphertextsNotAt(seeded.tenantId, 2)
    const stolen = async () => {
      await sql()`UPDATE "tenant_data_key_rotation" SET "lease_owner" = 'console-thief' WHERE "id" = ${rotation.id}`
      return communityOnly()
    }
    expect(await runner.runDataKeyRotation(rotation.id, { workerId: "console-stale", loadFamilies: stolen })).toBe(
      "interrupted",
    )
    expect(await ciphertextsNotAt(seeded.tenantId, 2)).toEqual(before)
    expect(await rotationRow(rotation.id)).toMatchObject({ lease_owner: "console-thief", status: "running" })
  })

  test("keeps the old key and blocks retirement while a value cannot be opened, then finishes once it is re-entered", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-unreadable")
    const { encryptWithDek } = await import("../envelope")
    const [broken] = await sql()`
      INSERT INTO "llm_config" ("tenant_id", "provider_id", "model_id", "provider_config_enc")
      VALUES (${seeded.tenantId}, 'openai', 'broken', ${await encryptWithDek({ apiKey: "x" }, randomBytes(32).toString("hex"))})
      RETURNING "id"`
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    const { logger } = await import("#lib/server/server-logger.ts")
    const errorSpy = spyOn(logger, "error")
    try {
      expect(await run(rotation.id, { quietMs: 0 })).toBe("blocked")
      expect(errorSpy).toHaveBeenCalledWith(
        "sealed value could not be opened during data key rotation",
        expect.objectContaining({
          event: "tenant_key_rotation_unreadable_value",
          family: "llm_config.provider_config",
        }),
      )
    } finally {
      errorSpy.mockRestore()
    }
    expect(await rotationRow(rotation.id)).toMatchObject({
      status: "running",
      blocked_reason: "tenant_secret_unreadable",
      unreadable_count: 1,
    })
    expect(await versionRows(seeded.tenantId)).toEqual([
      { version: 1, state: "retiring", has_key: true },
      { version: 2, state: "active", has_key: true },
    ])
    const [blocked] = await audits(seeded.tenantId, "data_key_rotation_blocked")
    expect(blocked?.details).toMatchObject({
      reason: "tenant_secret_unreadable",
      families: ["llm_config.provider_config"],
    })

    const reentered = await fields.encryptTenantField(
      { apiKey: "re-entered" },
      seeded.tenantId,
      "llm_config.provider_config",
    )
    await sql()`UPDATE "llm_config" SET "provider_config_enc" = ${reentered} WHERE "id" = ${String(broken?.id)}`
    await sql()`UPDATE "tenant_data_key_rotation" SET "next_run_at" = now() WHERE "id" = ${rotation.id}`
    expect(await run(rotation.id, { quietMs: 0 })).toBe("completed")
    ring.clearTenantDekCache()
    expect(Object.keys(await openEveryCommunityFamily(sql(), seeded)).length).toBe(
      community.COMMUNITY_SEALED_FIELD_FAMILIES.length,
    )
  })

  test("refuses to retire the old key while an unregistered sealed column still holds it", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-unregistered")
    await sql()`CREATE TABLE "rotation_probe" ("id" uuid PRIMARY KEY, "tenant_id" uuid NOT NULL, "secret_enc" text)`
    try {
      const legacy = await fields.encryptTenantField({ token: "stray" }, seeded.tenantId, "declarative_plugin.secrets")
      await sql()`INSERT INTO "rotation_probe" VALUES (${randomUUID()}, ${seeded.tenantId}, ${legacy})`
      const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
      expect(await run(rotation.id, { quietMs: 0 })).toBe("blocked")
      const row = await rotationRow(rotation.id)
      expect(row).toMatchObject({ blocked_reason: "unregistered_sealed_column" })
      expect(row?.progress).toMatchObject({
        unregistered: [{ table: "rotation_probe", column: "secret_enc", count: 1 }],
      })
      expect((await versionRows(seeded.tenantId))[0]).toEqual({ version: 1, state: "retiring", has_key: true })
    } finally {
      await sql()`DROP TABLE "rotation_probe"`
    }
  })

  test("records a local administrator who has no user row id without failing the start", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-local-admin")
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, "local:owner@example.test")
    expect(await rotationRow(rotation.id)).toMatchObject({ started_by: null, status: "running" })
    expect(await run(rotation.id, { quietMs: 0 })).toBe("completed")
  })

  test("refuses rotation for a tenant without a data key and writes nothing", async () => {
    const tenantId = randomUUID()
    await sql()`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${tenantId}, 'no key', ${`no-key-${randomBytes(4).toString("hex")}`}, ${tenantId}, ${tenantId}, 'unused')`
    await expect(start.startTenantDataKeyRotation(tenantId, null)).rejects.toMatchObject({
      status: 409,
      code: "tenant_key_missing",
    })
    expect(await sql()`SELECT 1 FROM "tenant_data_key_rotation" WHERE "tenant_id" = ${tenantId}`).toHaveLength(0)
  })

  test("refuses rotation when the active key cannot be unwrapped", async () => {
    const tenantId = randomUUID()
    await sql()`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${tenantId}, 'bad key', ${`bad-key-${randomBytes(4).toString("hex")}`}, ${tenantId}, ${tenantId}, 'unused')`
    await sql()`INSERT INTO "tenant_data_key" ("tenant_id", "provider", "wrapped_dek") VALUES (${tenantId}, 'builtin', 'not-a-wrapped-key')`
    await expect(start.startTenantDataKeyRotation(tenantId, null)).rejects.toMatchObject({
      status: 409,
      code: "tenant_key_unreadable",
    })
    expect(await versionRows(tenantId)).toEqual([])
    expect(await sql()`SELECT 1 FROM "tenant_data_key_rotation" WHERE "tenant_id" = ${tenantId}`).toHaveLength(0)
  })

  test("re-wraps every key version when the key-encryption key changes", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-kek")
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    expect(await run(rotation.id, { quietMs: 3_600_000 })).toBe("waiting")
    const before = await openEveryCommunityFamily(sql(), seeded)
    const { rewrapBuiltinDeks } = await import("../kek-rotation")
    const oldKek = keys.current
    keys.previous = oldKek
    keys.current = randomBytes(32).toString("hex")
    try {
      expect(await rewrapBuiltinDeks()).toBeGreaterThanOrEqual(3)
      const wrapped =
        await sql()`SELECT "wrapped_dek" FROM "tenant_data_key_version" WHERE "tenant_id" = ${seeded.tenantId}`
      for (const row of wrapped) {
        await expect(Encryption.decrypt(String(row.wrapped_dek), keys.current)).resolves.toHaveLength(64)
      }
      ring.clearTenantDekCache()
      expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
    } finally {
      keys.previous = undefined
    }
  })

  async function insertBrokenProviderConfig(tenantId: string): Promise<string> {
    const { encryptWithDek } = await import("../envelope")
    const [broken] = await sql()`
      INSERT INTO "llm_config" ("tenant_id", "provider_id", "model_id", "provider_config_enc")
      VALUES (${tenantId}, 'openai', ${`broken-${randomBytes(3).toString("hex")}`}, ${await encryptWithDek({ apiKey: "x" }, randomBytes(32).toString("hex"))})
      RETURNING "id"`
    return String(broken?.id)
  }

  test("refuses to start while a console instance older than the key ring reported in the last 15 minutes", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-outdated-console")
    const older = `console-${randomUUID()}`
    await sql()`
      INSERT INTO "console_instance" ("instance_id", "schema_version", "started_at", "last_seen_at")
      VALUES (${older}, 281, now() - interval '1 hour', now() - interval '2 minutes')`
    try {
      await expect(start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)).rejects.toMatchObject({
        status: 409,
        code: "console_instance_outdated",
        details: { requiredSchemaVersion: 282, reportedSchemaVersion: 281, instances: 1 },
      })
      expect(await sql()`SELECT 1 FROM "tenant_data_key_rotation" WHERE "tenant_id" = ${seeded.tenantId}`).toHaveLength(
        0,
      )
      await sql()`UPDATE "console_instance" SET "last_seen_at" = now() - interval '16 minutes' WHERE "instance_id" = ${older}`
      const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
      expect(rotation.status).toBe("running")
      expect(await run(rotation.id, { quietMs: 0 })).toBe("completed")
    } finally {
      await sql()`DELETE FROM "console_instance" WHERE "instance_id" = ${older}`
    }
  })

  test("records this console instance's schema version and lets current instances rotate", async () => {
    const id = instances.consoleInstanceId()
    const version = await instances.bundledSchemaVersion()
    expect(version).toBeGreaterThanOrEqual(start.DATA_KEY_RING_SCHEMA_VERSION)
    await instances.reportConsoleInstance(id, version ?? 0)
    await instances.reportConsoleInstance(id, version ?? 0)
    try {
      expect(await sql()`SELECT "schema_version" FROM "console_instance" WHERE "instance_id" = ${id}`).toEqual([
        { schema_version: version },
      ])
      expect(await instances.consoleInstancesBelow(start.DATA_KEY_RING_SCHEMA_VERSION)).toEqual([])
      const seeded = await seedEveryCommunityFamily(sql(), "rotation-current-console")
      const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
      expect(await run(rotation.id, { quietMs: 0 })).toBe("completed")
    } finally {
      await sql()`DELETE FROM "console_instance" WHERE "instance_id" = ${id}`
    }
  })

  test("cancels a rotation blocked by an unreadable value, keeps the old key active and every value readable", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-cancel", 5)
    const before = await openEveryCommunityFamily(sql(), seeded)
    const broken = await insertBrokenProviderConfig(seeded.tenantId)
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    const duringSwitch = await fields.encryptTenantField(
      { token: "written-under-the-new-key" },
      seeded.tenantId,
      "declarative_plugin.secrets",
    )
    expect(duringSwitch.startsWith("ek1:k2:")).toBe(true)
    expect(await run(rotation.id, { quietMs: 0 })).toBe("blocked")
    expect((await ciphertextsNotAt(seeded.tenantId, 2)).length).toBeLessThan(
      (await ciphertextsNotAt(seeded.tenantId, 3)).length,
    )

    const cancelled = await cancel.cancelTenantDataKeyRotation(seeded.tenantId, rotation.id, seeded.userId)
    expect(cancelled).toMatchObject({
      id: rotation.id,
      status: "cancelled",
      phase: "cancelled",
      fromVersion: 1,
      toVersion: 2,
      blockedReason: "tenant_secret_unreadable",
    })
    expect(cancelled.cancelledAt).not.toBeNull()
    expect(await versionRows(seeded.tenantId)).toEqual([
      { version: 1, state: "active", has_key: true },
      { version: 2, state: "retiring", has_key: true },
    ])
    const [ringRow] = await sql()`SELECT "active_version" FROM "tenant_data_key" WHERE "tenant_id" = ${seeded.tenantId}`
    expect(ringRow).toEqual({ active_version: 1 })
    expect(await rotationRow(rotation.id)).toMatchObject({
      status: "cancelled",
      lease_owner: null,
      cancelled_by: seeded.userId,
    })
    ring.clearTenantDekCache()
    await sql()`DELETE FROM "llm_config" WHERE "id" = ${broken}`
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
    expect(await fields.readTenantField(duringSwitch, seeded.tenantId, {}, "declarative_plugin.secrets")).toEqual({
      token: "written-under-the-new-key",
    })
    expect((await ring.activeTenantDataKey(seeded.tenantId)).version).toBe(1)
    expect(await run(rotation.id, { quietMs: 0 })).toBe("busy")
    await expect(cancel.cancelTenantDataKeyRotation(seeded.tenantId, rotation.id, seeded.userId)).rejects.toMatchObject(
      { status: 409, code: "rotation_not_cancellable" },
    )

    const second = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    expect(second).toMatchObject({ fromVersion: 1, toVersion: 3 })
    expect(await run(second.id, { quietMs: 0 })).toBe("completed")
    expect(await versionRows(seeded.tenantId)).toEqual([
      { version: 1, state: "retired", has_key: false },
      { version: 2, state: "retired", has_key: false },
      { version: 3, state: "active", has_key: true },
    ])
    ring.clearTenantDekCache()
    expect(await openEveryCommunityFamily(sql(), seeded)).toEqual(before)
  })

  test("refuses to cancel a rotation that is not blocked by an unreadable value, or another tenant's", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-cancel-refused")
    const other = await seedEveryCommunityFamily(sql(), "rotation-cancel-foreign")
    const rotation = await start.startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    await expect(cancel.cancelTenantDataKeyRotation(seeded.tenantId, rotation.id, seeded.userId)).rejects.toMatchObject(
      { status: 409, code: "rotation_not_cancellable" },
    )
    await expect(cancel.cancelTenantDataKeyRotation(other.tenantId, rotation.id, other.userId)).rejects.toMatchObject({
      status: 404,
      code: "job_not_found",
    })
    expect(await rotationRow(rotation.id)).toMatchObject({ status: "running", cancelled_at: null })
    expect(await run(rotation.id, { quietMs: 0 })).toBe("completed")
    await expect(cancel.cancelTenantDataKeyRotation(seeded.tenantId, rotation.id, seeded.userId)).rejects.toMatchObject(
      { status: 409, code: "rotation_not_cancellable" },
    )
  })
})
