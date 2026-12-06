import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { GETTING_STARTED_TASK_DEFINITIONS } from "#lib/getting-started/tasks.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[getting-started sync postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined
let sync: typeof import("./sync-progress").syncGettingStartedTaskProgress

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function progressRows(tenantId: string) {
  return (await sql())`
    SELECT "task_id", "status" FROM "getting_started_task_progress" WHERE "tenant_id" = ${tenantId}
  `
}

describe.skipIf(!available)("syncGettingStartedTaskProgress (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("gs_progress"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    sync = (await import("./sync-progress")).syncGettingStartedTaskProgress
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("concurrent first loads of a fresh tenant all succeed and seed one row per task", async () => {
    const tenant = await insertTenant("fresh")
    const results = await Promise.all(Array.from({ length: 8 }, () => sync(tenant, { models: true })))
    for (const result of results) {
      expect(result.models).toBe(true)
      expect(result.personas).toBe(false)
    }
    const rows = await progressRows(tenant)
    expect(rows).toHaveLength(GETTING_STARTED_TASK_DEFINITIONS.length)
    expect(new Set(rows.map((row) => row.task_id)).size).toBe(GETTING_STARTED_TASK_DEFINITIONS.length)
  })

  test("a load that loses the insert race still reconciles a newly completed task", async () => {
    const tenant = await insertTenant("race")
    const results = await Promise.all([sync(tenant, {}), sync(tenant, { roles: true }), sync(tenant, {})])
    expect(results[1]?.roles).toBe(true)
    const final = await sync(tenant, { roles: true })
    expect(final.roles).toBe(true)
    const rows = await progressRows(tenant)
    expect(rows.find((row) => row.task_id === "roles")?.status).toBe("complete")
  })

  test("a repeat load is idempotent and keeps a completed agents task complete", async () => {
    const tenant = await insertTenant("repeat")
    await sync(tenant, { agents: true })
    const again = await sync(tenant, {})
    expect(again.agents).toBe(true)
    expect(await progressRows(tenant)).toHaveLength(GETTING_STARTED_TASK_DEFINITIONS.length)
  })

  test("progress for a foreign tenant (negative control) is not touched", async () => {
    const tenant = await insertTenant("deployment")
    const foreign = await insertTenant("foreign-control")
    await sync(tenant, { models: true })
    expect(await progressRows(foreign)).toHaveLength(0)
  })
})
