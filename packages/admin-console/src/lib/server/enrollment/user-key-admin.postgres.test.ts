import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[user-key admin postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Admin = typeof import("./user-key-admin")
type Adoption = typeof import("./adoption-report")
type Reads = typeof import("./activation-read")

let scratch: ScratchDatabase | undefined
let admin: Admin
let adoption: Adoption
let reads: Reads

const HOUR = 3_600_000

type ActivationOptions = {
  readonly platform?: string | null
  readonly scope?: "machine" | "user" | "bot_replica" | null
  readonly mak?: "tpm" | "software" | null
  readonly status?: "active" | "revoked" | "unenrolled"
}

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

async function insertToken(tenantId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${id}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 100000, 10000, ${new Date(Date.now() + 86_400_000)}, ${randomUUID()})
  `
  return id
}

async function insertActivation(tenantId: string, token: string, options: ActivationOptions = {}): Promise<string> {
  const id = randomUUID()
  const mak = options.mak ?? null
  await sql()`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "platform", "scope",
      "mak_pub", "mak_thumbprint", "mak_protection", "mak_registered_at", "revoked_at", "unenrolled_at"
    ) VALUES (
      ${id}, ${tenantId}, ${token}, ${options.status ?? "active"},
      ${b64(`p-${id}`)}, ${b64(`t-${id}`)},
      ${options.platform === undefined ? "windows" : options.platform}, ${options.scope ?? null},
      ${mak ? sql().json({ kty: "EC", crv: "P-256", x: b64(`x-${id}`), y: b64(`y-${id}`) }) : null},
      ${mak ? b64(`m-${id}`) : null}, ${mak}, ${mak ? new Date() : null},
      ${options.status === "revoked" ? new Date() : null}, ${options.status === "unenrolled" ? new Date() : null}
    )
  `
  return id
}

async function insertKey(
  tenantId: string,
  activationId: string,
  userId: string,
  options: { binding: "machine_attested" | "asserted"; attestedAgoHours?: number; platform?: string | null },
): Promise<string> {
  const id = randomUUID()
  const attestedAt =
    options.binding === "machine_attested" ? new Date(Date.now() - (options.attestedAgoHours ?? 1) * HOUR) : null
  await sql()`
    INSERT INTO "enrollment_user_key" (
      "id", "tenant_id", "activation_id", "user_id", "os_account", "key_pub", "key_thumbprint", "binding", "status",
      "attested_at", "last_seen_at", "platform"
    ) VALUES (
      ${id}, ${tenantId}, ${activationId}, ${userId}, ${b64("os")}, ${b64(`kp-${id}`)}, ${b64(`kt-${id}`)},
      ${options.binding}, 'active', ${attestedAt}, now(), ${options.platform === undefined ? "windows" : options.platform}
    )
  `
  return id
}

async function insertRegistration(
  tenantId: string,
  userId: string,
  options: { activationId?: string | null; hostname?: string; agentVersion?: string; agentType?: string } = {},
): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "agent_registration" (
      "id", "tenant_id", "user_id", "hostname", "agent_version", "agent_type", "enrollment_activation_id",
      "last_heartbeat_at"
    ) VALUES (
      ${id}, ${tenantId}, ${userId}, ${options.hostname ?? `host-${id.slice(0, 8)}`}, ${options.agentVersion ?? "1.0.0"},
      ${options.agentType ?? "tui"}, ${options.activationId ?? null}, now()
    )
  `
  return id
}

async function allDevicePages(tenantId: string, state: Parameters<Adoption["adoptionDevicePage"]>[1]["state"]) {
  const ids: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const result = await adoption.adoptionDevicePage(tenantId, { state, limit: 500, ...(cursor ? { cursor } : {}) })
    ids.push(...result.data.map((item) => item.id))
    if (!result.nextCursor) return ids
    cursor = result.nextCursor
  }
  throw new Error("paging did not finish")
}

describe.skipIf(!available)("fleet readiness and adoption (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("user_key_admin"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    admin = await import("./user-key-admin")
    adoption = await import("./adoption-report")
    reads = await import("./activation-read")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a user with one attested and one asserted device is counted as refused", async () => {
    const tenant = await insertTenant("mixed")
    const token = await insertToken(tenant)
    const attestedMachine = await insertActivation(tenant, token, { mak: "tpm" })
    const assertedMachine = await insertActivation(tenant, token, { platform: "macos" })
    const mixed = await insertUser(tenant)
    const clean = await insertUser(tenant)
    await insertKey(tenant, attestedMachine, mixed, { binding: "machine_attested" })
    await insertKey(tenant, assertedMachine, mixed, { binding: "asserted", platform: "macos" })
    await insertKey(tenant, attestedMachine, clean, { binding: "machine_attested" })
    const readiness = await admin.enrolledDeviceReadiness(tenant, new Date(), 7)
    expect(readiness.counts).toEqual({
      attestedFresh: 2,
      attestedStale: 0,
      asserted: 0,
      userEnrollment: 0,
      proofLess: 0,
    })
    expect(readiness.refusedUsers).toBe(1)
    expect(readiness.deviceSessions).toEqual({
      attestedFresh: 2,
      attestedStale: 0,
      asserted: 1,
      userEnrollment: 0,
      proofLess: 0,
    })
    const refused = await adoption.adoptionUserPage(tenant, { tier: "refused", limit: 100 }, new Date())
    expect(refused.data.map((item) => item.userId)).toEqual([mixed])
    expect(refused.data[0]?.email).toBe(`${mixed}@example.test`)
  })

  test("proof-less sessions count as refused", async () => {
    const tenant = await insertTenant("proofless")
    const token = await insertToken(tenant)
    const attested = await insertActivation(tenant, token, { mak: "software" })
    const person = await insertUser(tenant)
    await insertKey(tenant, attested, person, { binding: "machine_attested", attestedAgoHours: 30 })
    await insertRegistration(tenant, person, { hostname: "proofless-host", agentVersion: "0.9.0" })
    await insertRegistration(tenant, person, { hostname: "gateway", agentType: "integration", agentVersion: "gateway" })
    const readiness = await admin.enrolledDeviceReadiness(tenant, new Date(), 7)
    expect(readiness.counts.attestedStale).toBe(1)
    expect(readiness.deviceSessions.proofLess).toBe(1)
    expect(readiness.refusedUsers).toBe(1)
    const report = await adoption.adoptionReport(tenant, new Date())
    expect(report.devices.states.attestedSoftware.count).toBe(1)
    expect(report.proofLess.byAgentVersion).toEqual([{ agentVersion: "0.9.0", count: 1, share: 1, percent: 100 }])
  })

  test("bot replicas are excluded from readiness, the report and the drill-down", async () => {
    const tenant = await insertTenant("bots")
    const token = await insertToken(tenant)
    const replica = await insertActivation(tenant, token, { scope: "bot_replica", platform: "linux" })
    const machine = await insertActivation(tenant, token, { platform: "linux" })
    const bot = await insertUser(tenant)
    await insertRegistration(tenant, bot, { activationId: replica })
    await insertKey(tenant, replica, bot, { binding: "asserted" })
    const readiness = await admin.enrolledDeviceReadiness(tenant, new Date(), 7)
    expect(readiness.counts).toEqual({
      attestedFresh: 0,
      attestedStale: 0,
      asserted: 0,
      userEnrollment: 0,
      proofLess: 0,
    })
    const report = await adoption.adoptionReport(tenant, new Date())
    expect(report.devices.total).toBe(1)
    expect(report.userKeys.total).toBe(0)
    expect(report.proofLess.total).toBe(0)
    expect(await allDevicePages(tenant, "non_windows")).toEqual([machine])
  })

  test("foreign-tenant negative control rows never reach the deployment tenant's readiness or report", async () => {
    const tenant = await insertTenant("deployment")
    const foreign = await insertTenant("foreign-control")
    const token = await insertToken(tenant)
    const foreignToken = await insertToken(foreign)
    const machine = await insertActivation(tenant, token, { mak: "tpm" })
    const foreignMachine = await insertActivation(foreign, foreignToken, { mak: "tpm" })
    const foreignUser = await insertUser(foreign)
    await insertKey(foreign, foreignMachine, foreignUser, { binding: "machine_attested" })
    await insertRegistration(foreign, foreignUser, { activationId: machine })
    const readiness = await admin.enrolledDeviceReadiness(tenant, new Date(), 7)
    expect(readiness.counts).toEqual({
      attestedFresh: 0,
      attestedStale: 0,
      asserted: 0,
      userEnrollment: 0,
      proofLess: 0,
    })
    const report = await adoption.adoptionReport(tenant, new Date())
    expect(report.devices.total).toBe(1)
    expect(report.userKeys.total).toBe(0)
    expect(await allDevicePages(tenant, "attested_tpm")).toEqual([machine])
    const users = await adoption.adoptionUserPage(tenant, { tier: "attestedFresh", limit: 100 }, new Date())
    expect(users.data).toEqual([])
    expect(await reads.findTenantActivation(tenant, foreignMachine)).toBeNull()
  })

  test("every active device is in exactly one adoption state", async () => {
    const tenant = await insertTenant("states")
    const token = await insertToken(tenant)
    const expected = {
      attested_tpm: await insertActivation(tenant, token, { mak: "tpm", scope: "machine" }),
      attested_software: await insertActivation(tenant, token, { mak: "software", scope: "machine" }),
      attestable: await insertActivation(tenant, token, { platform: "Windows" }),
      non_windows: await insertActivation(tenant, token, { platform: null }),
      user_enrolled: await insertActivation(tenant, token, { scope: "user" }),
    }
    await insertActivation(tenant, token, { status: "revoked" })
    await insertActivation(tenant, token, { scope: "bot_replica" })
    const report = await adoption.adoptionReport(tenant, new Date())
    expect(report.devices.total).toBe(5)
    const seen: string[] = []
    for (const [state, id] of Object.entries(expected)) {
      expect(report.devices.states[EnrollmentAdoption.DEVICE_STATE_KEYS[state as keyof typeof expected]].count).toBe(1)
      const ids = await allDevicePages(tenant, state as keyof typeof expected)
      expect(ids).toEqual([id])
      seen.push(...ids)
    }
    expect(new Set(seen).size).toBe(5)
  })

  test("user keys are reported by binding and platform with the share admitted under the policy", async () => {
    const tenant = await insertTenant("keys")
    const token = await insertToken(tenant)
    const withMak = await insertActivation(tenant, token, { mak: "tpm" })
    const withoutMak = await insertActivation(tenant, token)
    const users = await Promise.all([insertUser(tenant), insertUser(tenant), insertUser(tenant), insertUser(tenant)])
    await insertKey(tenant, withMak, users[0], { binding: "machine_attested" })
    await insertKey(tenant, withMak, users[1], { binding: "machine_attested", attestedAgoHours: 48 })
    await insertKey(tenant, withoutMak, users[2], { binding: "machine_attested" })
    await insertKey(tenant, withoutMak, users[3], { binding: "asserted", platform: null })
    const report = await adoption.adoptionReport(tenant, new Date())
    expect(report.userKeys.total).toBe(4)
    expect(report.userKeys.admitted).toEqual({ count: 1, share: 0.25, percent: 25 })
    expect(report.userKeys.byBindingPlatform).toEqual([
      { binding: "machine_attested", platform: "windows", admitted: 1, count: 3, share: 0.75, percent: 75 },
      { binding: "asserted", platform: "unknown", admitted: 0, count: 1, share: 0.25, percent: 25 },
    ])
  })

  test("a fleet of more than 500 devices pages completely, including devices enrolled at the same instant", async () => {
    const tenant = await insertTenant("paging")
    const token = await insertToken(tenant)
    await sql()`
      INSERT INTO "enrollment_activation" (
        "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "platform", "created_at"
      )
      SELECT gen_random_uuid(), ${tenant}, ${token}, 'active',
        substr(md5(g::text) || md5(g::text), 1, 43), substr(md5(g::text || 't') || md5(g::text || 'u'), 1, 43),
        'linux', CASE WHEN g % 3 = 0 THEN TIMESTAMPTZ '2027-01-15 08:00:00.123456+00' ELSE now() - g * INTERVAL '1 second' END
      FROM generate_series(1, 1203) AS g
    `
    const ids = await allDevicePages(tenant, "non_windows")
    expect(ids).toHaveLength(1203)
    expect(new Set(ids).size).toBe(1203)
    const listed = await reads.listActivationPage(tenant, { status: "active", limit: 500 })
    expect(listed.items).toHaveLength(500)
    expect(listed.nextCursor).not.toBeNull()
  })
})
