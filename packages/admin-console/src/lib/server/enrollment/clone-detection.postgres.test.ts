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
if (!available) console.warn("[clone detection postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const warnings: Array<{ message: string; context: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    error: () => {},
    debug: () => {},
    warn: (message: string, context: unknown) => warnings.push({ message, context }),
  },
}))

type Detection = typeof import("./clone-detection")
type Reads = typeof import("./activation-read")
type Verdict = "first" | "duplicate" | "unavailable"

let scratch: ScratchDatabase | undefined
let detection: Detection
let reads: Reads

const HOUR = 3_600_000

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
}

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

async function insertUser(tenantId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${id}, ${tenantId}, ${id}, ${id}, ${`${id}@example.test`}, 'User')
  `
  return id
}

async function insertActivation(tenantId: string, scope: "machine" | "bot_replica" = "machine"): Promise<string> {
  const token = randomUUID()
  await sql()`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${token}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 1000, 1000, ${new Date(Date.now() + 86_400_000)}, ${randomUUID()})
  `
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "platform", "scope"
    ) VALUES (${id}, ${tenantId}, ${token}, 'active', ${b64(`p-${id}`)}, ${b64(`t-${id}`)}, 'windows', ${scope})
  `
  return id
}

async function heartbeat(
  tenantId: string,
  userId: string,
  activationId: string,
  hostname: string,
  hoursAgo = 0,
): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "agent_registration" (
      "id", "tenant_id", "user_id", "hostname", "agent_version", "agent_type", "enrollment_activation_id",
      "last_heartbeat_at"
    ) VALUES (${id}, ${tenantId}, ${userId}, ${hostname}, '1.0.0', 'tui', ${activationId}, ${new Date(Date.now() - hoursAgo * HOUR)})
  `
  return id
}

async function flags(activationId: string) {
  return sql()`
    SELECT "tenant_id", "details" FROM "audit_trail"
    WHERE "action" = 'enrollment_mak_duplicate_suspected' AND "resource_id" = ${activationId}
  `
}

function memoryDedupe(): (activationId: string) => Promise<Verdict> {
  const seen = new Set<string>()
  return async (activationId) => {
    if (seen.has(activationId)) return "duplicate"
    seen.add(activationId)
    return "first"
  }
}

async function badge(tenantId: string, activationId: string): Promise<boolean | undefined> {
  return (await reads.findTenantActivation(tenantId, activationId))?.possibleClone
}

describe.skipIf(!available)("clone detection (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("clone_detection"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    detection = await import("./clone-detection")
    reads = await import("./activation-read")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("two hostnames on one enrolment within 24 hours are flagged once, without hostnames, and nothing is revoked", async () => {
    const tenant = await insertTenant("clone")
    const user = await insertUser(tenant)
    const activation = await insertActivation(tenant)
    const first = await heartbeat(tenant, user, activation, "WS-ALPHA-SECRET", 2)
    const second = await heartbeat(tenant, user, activation, "ws-bravo-secret")
    await detection.runCloneDetection(new Date(), memoryDedupe())
    const rows = await flags(activation)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.tenant_id).toBe(tenant)
    const details = rows[0]?.details as Record<string, unknown>
    expect(details).toMatchObject({ activationId: activation, hostnameCount: 2, windowHours: 24 })
    expect([...(details.registrationIds as string[])].sort()).toEqual([first, second].sort())
    expect(JSON.stringify(details).toLowerCase()).not.toContain("secret")
    expect(JSON.stringify(warnings).toLowerCase()).not.toContain("secret")
    expect(await badge(tenant, activation)).toBe(true)
    const [state] = await sql()`SELECT "status" FROM "enrollment_activation" WHERE "id" = ${activation}`
    expect(state?.status).toBe("active")
    const revoked = await sql()`
      SELECT count(*)::int AS n FROM "agent_registration" WHERE "enrollment_activation_id" = ${activation}
        AND "revoked_at" IS NOT NULL
    `
    expect(revoked[0]?.n).toBe(0)
  })

  test("a rename after more than 24 hours is not flagged", async () => {
    const tenant = await insertTenant("rename")
    const user = await insertUser(tenant)
    const activation = await insertActivation(tenant)
    await heartbeat(tenant, user, activation, "old-name", 25)
    await heartbeat(tenant, user, activation, "new-name")
    await detection.runCloneDetection(new Date(), memoryDedupe())
    expect(await flags(activation)).toHaveLength(0)
    expect(await badge(tenant, activation)).toBe(false)
  })

  test("several users on the same host, in any letter case, are not flagged", async () => {
    const tenant = await insertTenant("shared")
    const activation = await insertActivation(tenant)
    for (const hostname of ["SHARED-PC", "shared-pc", "Shared-PC"]) {
      await heartbeat(tenant, await insertUser(tenant), activation, hostname)
    }
    await detection.runCloneDetection(new Date(), memoryDedupe())
    expect(await flags(activation)).toHaveLength(0)
    expect(await badge(tenant, activation)).toBe(false)
  })

  test("foreign-tenant negative control registrations never flag a deployment activation", async () => {
    const tenant = await insertTenant("deployment")
    const foreign = await insertTenant("foreign-control")
    const user = await insertUser(tenant)
    const outsider = await insertUser(foreign)
    const activation = await insertActivation(tenant)
    await heartbeat(tenant, user, activation, "real-host")
    await heartbeat(foreign, outsider, activation, "foreign-host")
    await detection.runCloneDetection(new Date(), memoryDedupe())
    expect(await flags(activation)).toHaveLength(0)
    expect(await badge(tenant, activation)).toBe(false)
    expect(await badge(foreign, activation)).toBeUndefined()
  })

  test("bot replicas are never flagged", async () => {
    const tenant = await insertTenant("bots")
    const user = await insertUser(tenant)
    const replica = await insertActivation(tenant, "bot_replica")
    await heartbeat(tenant, user, replica, "bot-a")
    await heartbeat(tenant, user, replica, "bot-b")
    await detection.runCloneDetection(new Date(), memoryDedupe())
    expect(await flags(replica)).toHaveLength(0)
  })

  test("the flag is written at most once per activation per 24 hours, and still written when Redis is down", async () => {
    const tenant = await insertTenant("dedupe")
    const user = await insertUser(tenant)
    const activation = await insertActivation(tenant)
    await heartbeat(tenant, user, activation, "host-one")
    await heartbeat(tenant, user, activation, "host-two")
    const dedupe = memoryDedupe()
    await detection.runCloneDetection(new Date(), dedupe)
    await detection.runCloneDetection(new Date(), dedupe)
    expect(await flags(activation)).toHaveLength(1)
    const unavailable = async (): Promise<Verdict> => "unavailable"
    await detection.runCloneDetection(new Date(), unavailable)
    expect(await flags(activation)).toHaveLength(1)

    const other = await insertActivation(tenant)
    await heartbeat(tenant, user, other, "host-three")
    await heartbeat(tenant, user, other, "host-four")
    await detection.runCloneDetection(new Date(), unavailable)
    await detection.runCloneDetection(new Date(), unavailable)
    expect(await flags(other)).toHaveLength(1)

    const later = new Date(Date.now() + 25 * HOUR)
    await sql()`
      UPDATE "agent_registration" SET "last_heartbeat_at" = ${later} WHERE "enrollment_activation_id" = ${other}
    `
    await detection.runCloneDetection(later, unavailable)
    expect(await flags(other)).toHaveLength(2)
  })
})
