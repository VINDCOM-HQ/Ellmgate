import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[device policy telemetry postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const TELEMETRY_POLLER = {
  replica: "gw:telemetry:000000000001",
  capabilities: ["device-refusal-heartbeat-v1"],
  lastSeenMs: Date.now(),
}
let pollers: Array<{ replica: string; capabilities: string[]; lastSeenMs: number }> | null = [TELEMETRY_POLLER]
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  readGatewayPollers: async () => pollers,
}))

type Telemetry = typeof import("./device-policy-telemetry")
type Refusals = typeof import("./gateway-device-refusals")
type Heartbeats = typeof import("./gateway-device-heartbeat")

const DAY = 86_400_000

let scratch: ScratchDatabase | undefined
let telemetry: Telemetry
let refusals: Refusals
let heartbeats: Heartbeats

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
}

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string, mode: "off" | "report" | "enforce"): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" (
      "id", "name", "slug", "entra_directory_id", "idp_directory_id", "require_enrolled_device_mode", "audit_signing_key_enc"
    ) VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${mode}, ${await testAuditSigningKeyEnc()})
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

async function insertActivation(tenantId: string, status: "active" | "unenrolled", hostname: string): Promise<string> {
  const token = randomUUID()
  await sql()`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${token}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 1000, 1000, ${new Date(Date.now() + DAY)}, ${randomUUID()})
  `
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "platform", "hostname",
      "unenrolled_at"
    ) VALUES (
      ${id}, ${tenantId}, ${token}, ${status}, ${b64(`p-${id}`)}, ${b64(`t-${id}`)}, 'windows', ${hostname},
      ${status === "unenrolled" ? new Date() : null}
    )
  `
  return id
}

async function insertOwnedKey(tenantId: string, activationId: string, userId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_user_key" (
      "id", "tenant_id", "activation_id", "user_id", "os_account", "key_pub", "key_thumbprint", "binding"
    ) VALUES (
      ${id}, ${tenantId}, ${activationId}, ${userId}, ${b64(`os-${id}`)}, ${b64(`op-${id}`)}, ${b64(`ot-${id}`)}, 'asserted'
    )
  `
  return id
}

async function agentHeartbeat(tenantId: string, userId: string, activationId: string, hostname: string): Promise<void> {
  await sql()`
    INSERT INTO "agent_registration" (
      "id", "tenant_id", "user_id", "hostname", "agent_version", "agent_type", "enrollment_activation_id",
      "last_heartbeat_at"
    ) VALUES (${randomUUID()}, ${tenantId}, ${userId}, ${hostname}, '1.0.0', 'tui', ${activationId}, ${new Date()})
  `
}

async function insertAged(tenantId: string, record: GatewayDeviceRefusals.Event, at: Date): Promise<void> {
  const action = record.outcome === "would_refuse" ? "gateway_device_would_refuse" : "gateway_device_refused"
  await sql()`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "resource_id", "details", "created_at")
    VALUES (
      ${tenantId}, ${randomUUID()}, ${action}, 'user', ${record.userId},
      ${sql().json(JSON.parse(JSON.stringify(refusals.gatewayRefusalDetails(record))))}, ${at}
    )
  `
}

async function modeChange(tenantId: string, afterMode: string, at: Date): Promise<void> {
  await sql()`
    INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "resource_id", "details", "created_at")
    VALUES (
      ${tenantId}, ${randomUUID()}, 'tenant_require_enrolled_device_change', 'tenant', ${tenantId},
      ${sql().json({ beforeMode: "off", afterMode })}, ${at}
    )
  `
}

function heartbeat(overrides: Partial<GatewayDeviceHeartbeat.Heartbeat> = {}): GatewayDeviceHeartbeat.Heartbeat {
  return GatewayDeviceHeartbeat.Heartbeat.parse({
    instanceId: "gw:telemetry:000000000001",
    gatewayVersion: "0.1.0",
    reportingVersion: GatewayDeviceHeartbeat.REPORTING_VERSION,
    windowStart: new Date(Date.now() - 600_000).toISOString(),
    windowEnd: new Date().toISOString(),
    evaluated: { enforce: 0, report: 500 },
    refused: 0,
    wouldRefuse: 0,
    dropped: { queueFull: 0, windowCap: 0, deliveryFailed: 0 },
    droppedRequests: 0,
    ...overrides,
  })
}

function event(
  userId: string,
  reason: GatewayDeviceRefusals.Reason,
  extra: Partial<GatewayDeviceRefusals.Event> = {},
): GatewayDeviceRefusals.Event {
  return GatewayDeviceRefusals.Event.parse({
    userId,
    reason,
    enrollmentId: null,
    userKeyId: null,
    occurredAt: new Date().toISOString(),
    outcome: "refused",
    count: 1,
    ...extra,
  })
}

describe.skipIf(!available)("device policy telemetry (scratch Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("device_policy_telemetry"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    telemetry = await import("./device-policy-telemetry")
    refusals = await import("./gateway-device-refusals")
    heartbeats = await import("./gateway-device-heartbeat")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("ingested gateway records become windowed counts, top lists and the safe-to-enforce verdict", async () => {
    const now = new Date(Date.now() + 1000)
    const tenant = await insertTenant("telemetry", "report")
    const foreign = await insertTenant("telemetry-foreign", "report")
    const [alice, bob, carol] = [await insertUser(tenant), await insertUser(tenant), await insertUser(tenant)]
    const outsider = await insertUser(foreign)
    const cloned = await insertActivation(tenant, "active", "WS-CLONE")
    const gone = await insertActivation(tenant, "unenrolled", "WS-GONE")
    await agentHeartbeat(tenant, alice, cloned, "ws-clone-a")
    await agentHeartbeat(tenant, alice, cloned, "ws-clone-b")
    const aliceKey = await insertOwnedKey(tenant, cloned, alice)
    await modeChange(tenant, "report", new Date(now.getTime() - 10 * DAY))

    const desktop = { issuer: "local", clientId: "ellmgate-desktop" } as const
    const tui = { issuer: "enterprise", clientId: "ellmgate-tui" } as const
    expect(
      await refusals.recordGatewayDeviceRefusals(tenant, [
        event(alice, "asserted", {
          enrollmentId: cloned,
          userKeyId: aliceKey,
          outcome: "would_refuse",
          client: desktop,
          count: 30,
        }),
        event(alice, "no_device", { outcome: "would_refuse", client: tui, count: 5 }),
        event(outsider, "no_device", { outcome: "would_refuse", client: tui, count: 99 }),
      ]),
    ).toBe(2)
    await insertAged(
      tenant,
      event(bob, "revoked", { enrollmentId: gone, userKeyId: randomUUID(), outcome: "refused", count: 4 }),
      new Date(now.getTime() - 3 * DAY),
    )
    await insertAged(tenant, event(carol, "replayed", { enrollmentId: gone }), new Date(now.getTime() - 20 * DAY))

    await refusals.recordGatewayDeviceRefusals(foreign, [
      event(outsider, "no_device", { outcome: "would_refuse", count: 50 }),
    ])

    const report = DevicePolicyTelemetry.Report.parse(await telemetry.devicePolicyTelemetry(tenant, now, "30d"))
    expect(report.mode).toBe("report")
    const [day, week, month] = report.windows
    expect(day).toMatchObject({
      window: "24h",
      requests: 35,
      users: 1,
      devices: 1,
      refusedRequests: 0,
      wouldRefuseRequests: 35,
    })
    expect(week).toMatchObject({
      window: "7d",
      requests: 39,
      users: 2,
      devices: 2,
      refusedRequests: 4,
      wouldRefuseRequests: 35,
    })
    expect(month).toMatchObject({ window: "30d", requests: 40, users: 3, devices: 2, refusedRequests: 5 })
    const byCategory = Object.fromEntries((month?.categories ?? []).map((c) => [c.category, c]))
    expect(byCategory.not_attested).toEqual({ category: "not_attested", requests: 30, users: 1, devices: 1 })
    expect(byCategory.no_assertion).toEqual({ category: "no_assertion", requests: 5, users: 1, devices: 0 })
    expect(byCategory.revoked?.requests).toBe(4)
    expect(byCategory.stale?.requests).toBe(1)
    expect(byCategory.bad_signature?.requests).toBe(0)

    expect(report.top.devices.map((d) => [d.enrollmentId, d.requests, d.status, d.possibleClone])).toEqual([
      [cloned, 30, "active", true],
      [gone, 5, "unenrolled", false],
    ])
    expect(report.top.devices[0]?.reportedHostname).toBe("WS-CLONE")
    expect(report.top.devices[1]?.categories).toEqual(["revoked", "stale"])
    expect(report.top.flags).toEqual({ scannedDevices: 2, cloneSuspectedDevices: 1, unenrolledDevices: 1 })
    expect(report.top.clients).toEqual([
      { issuer: "local", clientId: "ellmgate-desktop", requests: 30, users: 1 },
      { issuer: "enterprise", clientId: "ellmgate-tui", requests: 5, users: 1 },
    ])

    expect(report.safeToEnforce).toMatchObject({
      state: "not_safe",
      gatewayWouldRefuseUsers: 1,
      gatewayWouldRefuseRequests: 35,
      consoleWouldRefuseUsers: 0,
      observedDays: 10,
    })

    const narrow = await telemetry.devicePolicyTelemetry(tenant, now, "24h")
    expect(narrow.top.devices.map((d) => d.enrollmentId)).toEqual([cloned])

    const foreignReport = await telemetry.devicePolicyTelemetry(foreign, now, "30d")
    expect(foreignReport.windows[2]?.requests).toBe(50)
    expect(foreignReport.top.devices).toEqual([])
  })

  test("a quiet report window long enough is safe to enforce; a short one is still collecting", async () => {
    const now = new Date(Date.now() + 1000)
    const quiet = await insertTenant("telemetry-quiet", "report")
    await modeChange(quiet, "report", new Date(now.getTime() - 8 * DAY))
    const silent = await telemetry.devicePolicyTelemetry(quiet, now, "7d")
    expect(silent.safeToEnforce.state).toBe("insufficient_data")
    expect(silent.safeToEnforce.insufficient).toEqual(["no_heartbeat", "no_evaluated_requests", "outdated_gateway"])

    await heartbeats.recordGatewayHeartbeat(quiet, heartbeat({ evaluated: { enforce: 0, report: 0 } }))
    const idle = (await telemetry.devicePolicyTelemetry(quiet, now, "7d")).safeToEnforce
    expect(idle.state).toBe("insufficient_data")
    expect(idle.insufficient).toEqual(["no_evaluated_requests"])

    await heartbeats.recordGatewayHeartbeat(
      quiet,
      heartbeat({ windowStart: new Date(Date.now() - 300_000).toISOString() }),
    )
    const proven = DevicePolicyTelemetry.Report.parse(await telemetry.devicePolicyTelemetry(quiet, now, "7d"))
    expect(proven.safeToEnforce.state).toBe("safe")
    expect(proven.safeToEnforce.evidence).toMatchObject({ heartbeats: 2, gatewayInstances: 1, evaluatedRequests: 500 })

    pollers = [...(pollers ?? []), { replica: "legacy:0123456789abcdef", capabilities: [], lastSeenMs: Date.now() }]
    const unheard = (await telemetry.devicePolicyTelemetry(quiet, now, "7d")).safeToEnforce
    expect(unheard.state).toBe("insufficient_data")
    expect(unheard.insufficient).toEqual(["outdated_gateway"])
    expect(unheard.evidence.silentGateways).toBe(1)
    for (const unreadable of [null, []]) {
      pollers = unreadable
      const blind = (await telemetry.devicePolicyTelemetry(quiet, now, "7d")).safeToEnforce
      expect(blind.state).toBe("insufficient_data")
      expect(blind.insufficient).toEqual(["outdated_gateway"])
      expect(blind.evidence.gatewayInventoryAvailable).toBe(false)
    }
    pollers = [TELEMETRY_POLLER]

    await heartbeats.recordGatewayHeartbeat(
      quiet,
      heartbeat({
        windowStart: new Date(Date.now() - 200_000).toISOString(),
        dropped: { queueFull: 0, windowCap: 0, deliveryFailed: 1 },
        droppedRequests: 3,
      }),
    )
    const lossy = (await telemetry.devicePolicyTelemetry(quiet, now, "7d")).safeToEnforce
    expect(lossy.state).toBe("insufficient_data")
    expect(lossy.insufficient).toEqual(["dropped_records"])

    const fresh = await insertTenant("telemetry-fresh", "report")
    await modeChange(fresh, "off", new Date(now.getTime() - 20 * DAY))
    await modeChange(fresh, "report", new Date(now.getTime() - 2 * DAY))
    const verdict = (await telemetry.devicePolicyTelemetry(fresh, now, "7d")).safeToEnforce
    expect(verdict.state).toBe("collecting")
    expect(verdict.observedDays).toBe(2)

    const enforcing = await insertTenant("telemetry-enforce", "enforce")
    expect((await telemetry.devicePolicyTelemetry(enforcing, now, "7d")).safeToEnforce.state).toBe("enforcing")
  })

  test("records stored before outcome and count were recorded still count as one refused request each", async () => {
    const now = new Date()
    const tenant = await insertTenant("telemetry-legacy", "off")
    const user = await insertUser(tenant)
    await sql()`
      INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "resource_id", "details")
      VALUES (
        ${tenant}, ${randomUUID()}, 'gateway_device_refused', 'user', ${user},
        ${sql().json({ source: "gateway", reason: "bad_signature", enrollmentId: null, userKeyId: null, occurredAt: now.toISOString() })}
      )
    `
    const report = await telemetry.devicePolicyTelemetry(tenant, now, "24h")
    expect(report.windows[0]).toMatchObject({ requests: 1, users: 1, refusedRequests: 1 })
    expect(report.windows[0]?.categories.find((c) => c.category === "bad_signature")?.requests).toBe(1)
    expect(report.safeToEnforce.state).toBe("not_reporting")
  })

  test("changing the policy mode drops the cached dashboard report at once", async () => {
    const tenant = await insertTenant("telemetry-cache", "report")
    const { devicePolicyReports } = await import("./device-policy-report-cache")
    const admin = await import("./user-key-admin")
    const load = async () =>
      DevicePolicyTelemetry.Report.parse(await telemetry.devicePolicyTelemetry(tenant, new Date(), "7d"))
    expect((await devicePolicyReports.get(tenant, "7d", Date.now(), load)).mode).toBe("report")
    const id = randomUUID()
    await admin.updateUserKeySettings({
      tenantId: tenant,
      changes: { requireEnrolledDeviceMode: "off" },
      actor: { userUuid: id, auditId: id, email: "owner@example.test", clientAddress: "198.51.100.7" },
      authorise: async () => {},
    })
    expect((await devicePolicyReports.get(tenant, "7d", Date.now(), load)).mode).toBe("off")
  })
})
