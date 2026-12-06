import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import * as actualLicenseEnforcement from "#lib/server/license-enforcement.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[getting-started status postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const licensed = new Set<string>()

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))
mock.module("#lib/server/license-enforcement.ts", () => ({
  ...actualLicenseEnforcement,
  getEffectiveLicense: async (tenantId: string) => ({ licensed: licensed.has(tenantId) }),
}))

let scratch: ScratchDatabase | undefined
let compute: typeof import("./compute-status").computeGettingStartedStatus

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function configureEverything(tenantId: string): Promise<void> {
  await sql()`
    INSERT INTO "llm_config" ("tenant_id", "provider_id", "model_id", "enabled")
    VALUES (${tenantId}, 'openai', 'gpt-test', true)
  `
  await sql()`
    INSERT INTO "agent_persona" ("tenant_id", "name", "mode", "prompt", "model_strategy", "model", "enabled")
    VALUES (${tenantId}, 'console-helper', 'primary', 'Help admins.', 'fixed',
      ${sql().json({ providerId: "openai", modelId: "gpt-test" })}, true)
  `
  await sql()`INSERT INTO "role" ("tenant_id", "name") VALUES (${tenantId}, 'Everyone')`
  await sql()`INSERT INTO "policy" ("tenant_id", "name", "type") VALUES (${tenantId}, 'Ask before shell', 'tool')`
  await sql()`UPDATE "tenant" SET "console_assistant_persona_name" = 'console-helper' WHERE "id" = ${tenantId}`
  licensed.add(tenantId)
}

async function recordProgress(tenantId: string, taskId: string, status: "pending" | "complete"): Promise<void> {
  await sql()`
    INSERT INTO "getting_started_task_progress" ("tenant_id", "task_id", "status", "completed_at")
    VALUES (${tenantId}, ${taskId}, ${status}, ${status === "complete" ? new Date() : null})
  `
}

async function progressStatus(tenantId: string, taskId: string): Promise<string | undefined> {
  const rows = await sql()`
    SELECT "status" FROM "getting_started_task_progress" WHERE "tenant_id" = ${tenantId} AND "task_id" = ${taskId}
  `
  return rows[0]?.status
}

describe.skipIf(!available)("computeGettingStartedStatus (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("gs_status"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    compute = (await import("./compute-status")).computeGettingStartedStatus
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a fresh deployment has every required step pending and no gateway step", async () => {
    const tenant = await insertTenant("fresh")
    const status = await compute(tenant, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(status.setupComplete).toBe(false)
    expect(status.summary.requiredComplete).toBe(0)
    expect(status.summary.requiredTotal).toBe(7)
    expect(status.tasks.map((task) => task.id)).not.toContain("gateway")
  })

  test("reads each step from the deployment's own configuration", async () => {
    const tenant = await insertTenant("configured")
    await configureEverything(tenant)
    await recordProgress(tenant, "agents", "complete")
    const status = await compute(tenant, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(Object.fromEntries(status.tasks.map((task) => [task.id, task.status]))).toEqual({
      "community-license": "complete",
      models: "complete",
      personas: "complete",
      "console-assistant": "complete",
      roles: "complete",
      policies: "complete",
      agents: "complete",
      mcp: "pending",
    })
    expect(status.setupComplete).toBe(true)
  })

  test("an install upgraded from the build with a gateway step stays complete and keeps its old row untouched", async () => {
    const tenant = await insertTenant("upgraded")
    await configureEverything(tenant)
    await recordProgress(tenant, "agents", "complete")
    await recordProgress(tenant, "gateway", "pending")
    const status = await compute(tenant, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(status.setupComplete).toBe(true)
    expect(status.summary.requiredComplete).toBe(status.summary.requiredTotal)
    expect(status.tasks.map((task) => task.id)).not.toContain("gateway")
    expect(await progressStatus(tenant, "gateway")).toBe("pending")
  })

  test("another tenant's configuration (negative control) completes nothing here", async () => {
    const tenant = await insertTenant("deployment")
    const foreign = await insertTenant("foreign-control")
    await configureEverything(foreign)
    const status = await compute(tenant, { ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(status.summary.requiredComplete).toBe(0)
  })
})
