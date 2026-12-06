import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[would-refuse postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const DAY = 86_400_000

let scratch: ScratchDatabase | undefined
let wouldRefuse: typeof import("./would-refuse")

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

async function audit(tenantId: string, action: string, subject: string, reason: string, at: Date): Promise<void> {
  await sql()`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "resource_id", "details", "created_at")
    VALUES (
      ${tenantId}, ${randomUUID()}, ${action}, 'tenant', ${tenantId},
      ${sql().json({ reason, purpose: "config", subject })}, ${at}
    )
  `
}

describe.skipIf(!available)("would-refuse counts (scratch Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("would_refuse"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    wouldRefuse = await import("./would-refuse")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("counts distinct users per reason over the window, for the caller's tenant only", async () => {
    const now = new Date()
    const tenant = await insertTenant("would-refuse")
    const foreign = await insertTenant("would-refuse-foreign")
    const [alice, bob, carol] = [randomUUID(), randomUUID(), randomUUID()]
    await audit(tenant, "enrolled_device_would_refuse", alice, "asserted", new Date(now.getTime() - DAY))
    await audit(tenant, "enrolled_device_would_refuse", alice, "asserted", new Date(now.getTime() - 2 * DAY))
    await audit(tenant, "enrolled_device_would_refuse", alice, "no_proof", new Date(now.getTime() - DAY))
    await audit(tenant, "enrolled_device_would_refuse", bob, "asserted", new Date(now.getTime() - 3 * DAY))
    await audit(tenant, "enrolled_device_would_refuse", carol, "no_mak", new Date(now.getTime() - 8 * DAY))
    await audit(tenant, "enrolled_device_required_refused", carol, "asserted", new Date(now.getTime() - DAY))
    await audit(foreign, "enrolled_device_would_refuse", randomUUID(), "asserted", new Date(now.getTime() - DAY))

    expect(await wouldRefuse.wouldRefuseCounts(tenant, now, 7)).toEqual({
      windowDays: 7,
      users: 2,
      reasons: { noProof: 1, asserted: 2, attestationStale: 0, noMak: 0, machineProof: 0 },
    })
    expect((await wouldRefuse.wouldRefuseCounts(foreign, now, 7)).users).toBe(1)
    expect((await wouldRefuse.wouldRefuseCounts(randomUUID(), now, 7)).users).toBe(0)
  })
})
