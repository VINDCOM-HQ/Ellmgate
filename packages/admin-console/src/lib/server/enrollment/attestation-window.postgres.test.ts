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
if (!available)
  console.warn("[attestation window postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined
let admin: typeof import("./user-key-admin")
let source: typeof import("#lib/server/gateway-device-policy-source.ts")
let policies: typeof import("./user-key-policy")

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string, mode: "off" | "report" | "enforce"): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "require_enrolled_device_mode", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${mode}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

function actor() {
  const id = randomUUID()
  return { userUuid: id, auditId: id, email: "owner@example.test", clientAddress: "198.51.100.7" }
}

async function changeWindow(tenantId: string, hours: number): Promise<void> {
  await admin.updateUserKeySettings({
    tenantId,
    changes: { attestationMaxAgeHours: hours },
    actor: actor(),
    authorise: async () => {},
  })
}

describe.skipIf(!available)("attestation window changes (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("attest_window"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    admin = await import("./user-key-admin")
    source = await import("#lib/server/gateway-device-policy-source.ts")
    policies = await import("./user-key-policy")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a window change is audited with the before and after hours", async () => {
    const tenant = await insertTenant("deployment", "report")
    await changeWindow(tenant, 48)
    const rows = await sql()`
      SELECT "action", "details" FROM "audit_trail"
      WHERE "tenant_id" = ${tenant} AND "action" = 'enrollment_user_key_settings_change'
    `
    expect(rows).toHaveLength(1)
    const details = rows[0]?.details as {
      before: { attestationMaxAgeHours: number }
      after: { attestationMaxAgeHours: number }
    }
    expect(details.before.attestationMaxAgeHours).toBe(24)
    expect(details.after.attestationMaxAgeHours).toBe(48)
  })

  test("the gateway device_policy reflects the new window immediately, even after the policy was cached", async () => {
    const tenant = await insertTenant("cached", "enforce")
    expect((await source.readGatewayDevicePolicy(tenant, null))?.attestationMaxAgeHours).toBe(24)
    await changeWindow(tenant, 6)
    expect((await policies.loadUserKeyPolicy(tenant)).attestationMaxAgeHours).toBe(6)
    expect((await source.readGatewayDevicePolicy(tenant, null))?.attestationMaxAgeHours).toBe(6)
  })

  test("the database refuses a window outside 1 to 168 hours even if the API is bypassed", async () => {
    const tenant = await insertTenant("bounds", "off")
    for (const hours of [0, 169]) {
      let refused = false
      try {
        await sql()`UPDATE "tenant" SET "attestation_max_age_hours" = ${hours} WHERE "id" = ${tenant}`
      } catch {
        refused = true
      }
      expect(refused).toBe(true)
    }
  })

  test("a foreign tenant's window (negative control) is not changed", async () => {
    const tenant = await insertTenant("home", "report")
    const foreign = await insertTenant("foreign-control", "report")
    await changeWindow(tenant, 72)
    expect((await policies.readUserKeyPolicy(foreign)).attestationMaxAgeHours).toBe(24)
  })
})
