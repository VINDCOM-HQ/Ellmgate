import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[gateway device heartbeat postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Heartbeats = typeof import("./gateway-device-heartbeat")

const DAY = 86_400_000
const REPLICA_A = "0f0e0d0c-0000-4000-8000-00000000000a"
const REPLICA_B = "0f0e0d0c-0000-4000-8000-00000000000b"
const WINDOW_START = new Date(Date.now() - 600_000).toISOString()

let scratch: ScratchDatabase | undefined
let heartbeats: Heartbeats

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

function heartbeat(overrides: Partial<GatewayDeviceHeartbeat.Heartbeat> = {}): GatewayDeviceHeartbeat.Heartbeat {
  return GatewayDeviceHeartbeat.Heartbeat.parse({
    instanceId: REPLICA_A,
    gatewayVersion: "0.1.0",
    reportingVersion: GatewayDeviceHeartbeat.REPORTING_VERSION,
    windowStart: WINDOW_START,
    windowEnd: new Date().toISOString(),
    evaluated: { enforce: 0, report: 100 },
    refused: 1,
    wouldRefuse: 2,
    dropped: { queueFull: 0, windowCap: 0, deliveryFailed: 0 },
    droppedRequests: 0,
    ...overrides,
  })
}

const poller = (replica: string, capabilities: readonly string[] = [GatewayDeviceHeartbeat.HEARTBEAT_CAPABILITY]) => ({
  replica,
  capabilities,
  lastSeenMs: Date.now(),
})

async function rowsOf(tenant: string) {
  return sql()`SELECT * FROM "gateway_device_heartbeat" WHERE "tenant_id" = ${tenant} ORDER BY "window_start"`
}

describe.skipIf(!available)("gateway device heartbeats (scratch Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("gateway_heartbeat"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    heartbeats = await import("./gateway-device-heartbeat")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a retried or replayed window is counted once and never shrinks", async () => {
    const tenant = await insertTenant("heartbeat-idempotent")
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())).toBe("accepted")
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())).toBe("accepted")
    let rows = await rowsOf(tenant)
    expect(rows).toHaveLength(1)
    expect(Number(rows[0]?.evaluated_report)).toBe(100)

    const retried = heartbeat({
      gatewayVersion: "0.1.1",
      evaluated: { enforce: 3, report: 150 },
      dropped: { queueFull: 1, windowCap: 2, deliveryFailed: 3 },
      droppedRequests: 9,
    })
    await heartbeats.recordGatewayHeartbeat(tenant, retried)
    await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())
    rows = await rowsOf(tenant)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ instance_id: REPLICA_A, gateway_version: "0.1.0" })
    expect(Number(rows[0]?.evaluated_report)).toBe(150)
    expect(Number(rows[0]?.evaluated_enforce)).toBe(3)
    expect(Number(rows[0]?.dropped_delivery_failed)).toBe(3)
    expect(Number(rows[0]?.dropped_requests)).toBe(9)

    await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ windowStart: new Date().toISOString() }))
    rows = await rowsOf(tenant)
    expect(rows).toHaveLength(2)
    const evidence = await heartbeats.heartbeatEvidence(tenant, new Date(Date.now() + 1000), [poller(REPLICA_A)])
    expect(evidence.evaluatedRequests).toBe(250)
    expect(evidence.heartbeats).toBe(2)
    const audit = await sql()`SELECT count(*)::int AS n FROM "audit_trail" WHERE "tenant_id" = ${tenant}`
    expect(audit[0]?.n).toBe(0)
  })

  test("the seven-day evidence sums the gateways, counts drops and gateways that predate the reporting", async () => {
    const tenant = await insertTenant("heartbeat-evidence")
    const foreign = await insertTenant("heartbeat-foreign-control")
    const now = new Date()
    await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())
    await heartbeats.recordGatewayHeartbeat(
      tenant,
      heartbeat({
        instanceId: REPLICA_B,
        reportingVersion: GatewayDeviceHeartbeat.REPORTING_VERSION - 1,
        evaluated: { enforce: 0, report: 20 },
        droppedRequests: 4,
      }),
    )
    await heartbeats.recordGatewayHeartbeat(
      foreign,
      heartbeat({ dropped: { queueFull: 7, windowCap: 0, deliveryFailed: 0 }, droppedRequests: 7 }),
    )
    await sql()`
      INSERT INTO "gateway_device_heartbeat" (
        "tenant_id", "instance_id", "window_start", "gateway_version", "min_reporting_version", "heartbeats",
        "evaluated_report", "dropped_queue_full", "first_seen_at", "last_seen_at", "window_end"
      ) VALUES (
        ${tenant}, 'gw:old:000000000003', ${new Date(now.getTime() - 9 * DAY)}, '0.0.9', 1, 5, 999, 50,
        ${new Date(now.getTime() - 9 * DAY)}, ${new Date(now.getTime() - 9 * DAY)}, ${new Date(now.getTime() - 9 * DAY)}
      )
    `
    const evidence = await heartbeats.heartbeatEvidence(tenant, new Date(now.getTime() + 1000), [
      poller(REPLICA_A),
      poller(REPLICA_B),
    ])
    expect(evidence).toMatchObject({
      heartbeats: 2,
      gatewayInstances: 2,
      evaluatedRequests: 120,
      droppedRecords: 0,
      droppedRequests: 4,
      outdatedGateways: 1,
      silentGateways: 0,
      gatewayInventoryAvailable: true,
    })
    expect(evidence.lastHeartbeatAt).toBeInstanceOf(Date)

    const empty = await heartbeats.heartbeatEvidence(await insertTenant("heartbeat-empty"), now, [poller(REPLICA_A)])
    expect(empty).toEqual({
      heartbeats: 0,
      gatewayInstances: 0,
      evaluatedRequests: 0,
      droppedRecords: 0,
      droppedRequests: 0,
      outdatedGateways: 0,
      silentGateways: 1,
      gatewayInventoryAvailable: true,
      lastHeartbeatAt: null,
    })
  })

  test("a gateway seen polling without a recent heartbeat, or without the capability, is silent", async () => {
    const tenant = await insertTenant("heartbeat-silent")
    const now = new Date(Date.now() + 1000)
    await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())
    const legacy = "legacy:0123456789abcdef"
    const evidence = await heartbeats.heartbeatEvidence(tenant, now, [
      poller(REPLICA_A),
      poller(REPLICA_B),
      poller(legacy, ["device-assertion-v1", "device-policy-report-v1"]),
    ])
    expect(evidence.silentGateways).toBe(2)
    expect((await heartbeats.heartbeatEvidence(tenant, now, null)).gatewayInventoryAvailable).toBe(false)
    const flushed = await heartbeats.heartbeatEvidence(tenant, now, [])
    expect(flushed.gatewayInventoryAvailable).toBe(false)
    expect(flushed.silentGateways).toBe(0)
    const withoutCapability = await heartbeats.heartbeatEvidence(tenant, now, [
      poller(REPLICA_A, ["device-assertion-v1"]),
    ])
    expect(withoutCapability.silentGateways).toBe(1)
  })

  test("new gateway instances beyond the hourly cap are refused while known ones still report", async () => {
    const tenant = await insertTenant("heartbeat-cap")
    await sql()`
      INSERT INTO "gateway_device_heartbeat" (
        "tenant_id", "instance_id", "window_start", "gateway_version", "min_reporting_version"
      )
      SELECT ${tenant}, 'gw:flood:' || n, now(), '0.1.0', 2
      FROM generate_series(1, ${heartbeats.HEARTBEAT_INSTANCE_CAP - 1}) AS n
    `
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())).toBe("accepted")
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ instanceId: REPLICA_B }))).toBe("instance_limit")
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ windowStart: new Date().toISOString() }))).toBe(
      "accepted",
    )
    const [count] = await sql()`
      SELECT count(DISTINCT "instance_id")::int AS n FROM "gateway_device_heartbeat" WHERE "tenant_id" = ${tenant}
    `
    expect(count?.n).toBe(heartbeats.HEARTBEAT_INSTANCE_CAP)
    await heartbeats.auditHeartbeatInstanceCap(tenant, REPLICA_B)
    await heartbeats.auditHeartbeatInstanceCap(tenant, "gw:flood:again")
    const audits = await sql()`
      SELECT "details" FROM "audit_trail"
      WHERE "tenant_id" = ${tenant} AND "action" = 'gateway_device_heartbeat_instance_limit'
    `
    expect(audits).toHaveLength(1)
    expect(audits[0]?.details).toMatchObject({ instanceId: REPLICA_B, cap: heartbeats.HEARTBEAT_INSTANCE_CAP })
    const other = await insertTenant("heartbeat-cap-other")
    expect(await heartbeats.recordGatewayHeartbeat(other, heartbeat({ instanceId: REPLICA_B }))).toBe("accepted")
  })

  test("concurrent new instances at the cap boundary admit exactly one", async () => {
    const tenant = await insertTenant("heartbeat-cap-race")
    await sql()`
      INSERT INTO "gateway_device_heartbeat" (
        "tenant_id", "instance_id", "window_start", "gateway_version", "min_reporting_version"
      )
      SELECT ${tenant}, 'gw:race:' || n, now(), '0.1.0', 2
      FROM generate_series(1, ${heartbeats.HEARTBEAT_INSTANCE_CAP - 1}) AS n
    `
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        heartbeats.recordGatewayHeartbeat(
          tenant,
          heartbeat({ instanceId: `0f0e0d0c-0000-4000-8000-0000000001${String(index).padStart(2, "0")}` }),
        ),
      ),
    )
    expect(outcomes.filter((outcome) => outcome === "accepted")).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === "instance_limit")).toHaveLength(7)
    const [count] = await sql()`
      SELECT count(DISTINCT "instance_id")::int AS n FROM "gateway_device_heartbeat" WHERE "tenant_id" = ${tenant}
    `
    expect(count?.n).toBe(heartbeats.HEARTBEAT_INSTANCE_CAP)
  })

  test("one instance may open only a bounded number of new windows an hour, and a retry always lands", async () => {
    const tenant = await insertTenant("heartbeat-window-cap")
    const base = Date.now() - 3_000_000
    const starts = Array.from({ length: heartbeats.HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR + 1 }, (_, index) =>
      new Date(base + index * 1000).toISOString(),
    )
    for (const windowStart of starts.slice(0, -1)) {
      expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ windowStart }))).toBe("accepted")
    }
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ windowStart: starts.at(-1) }))).toBe(
      "window_limit",
    )
    expect(
      await heartbeats.recordGatewayHeartbeat(
        tenant,
        heartbeat({ windowStart: starts[0], evaluated: { enforce: 0, report: 500 } }),
      ),
    ).toBe("accepted")
    expect(await heartbeats.recordGatewayHeartbeat(tenant, heartbeat({ instanceId: REPLICA_B }))).toBe("accepted")
  })

  test("the evidence counts only windows that overlap the last seven days", async () => {
    const tenant = await insertTenant("heartbeat-overlap")
    const now = new Date()
    await sql()`
      INSERT INTO "gateway_device_heartbeat" (
        "tenant_id", "instance_id", "window_start", "window_end", "gateway_version", "min_reporting_version",
        "evaluated_report", "dropped_queue_full", "first_seen_at", "last_seen_at"
      ) VALUES
        (${tenant}, ${REPLICA_A}, ${new Date(now.getTime() - 9 * DAY)}, ${new Date(now.getTime() - 8 * DAY)},
         '0.1.0', 2, 700, 3, ${new Date(now.getTime() - 8 * DAY)}, ${now}),
        (${tenant}, ${REPLICA_A}, ${new Date(now.getTime() - 8 * DAY)}, ${new Date(now.getTime() - 6 * DAY)},
         '0.1.0', 2, 40, 0, ${new Date(now.getTime() - 6 * DAY)}, ${new Date(now.getTime() - 6 * DAY)})
    `
    const evidence = await heartbeats.heartbeatEvidence(tenant, new Date(now.getTime() + 1000), [poller(REPLICA_A)])
    expect(evidence.evaluatedRequests).toBe(40)
    expect(evidence.droppedRecords).toBe(0)
    expect(evidence.heartbeats).toBe(1)
  })

  test("ingest never deletes; the retention batch removes only rows older than 35 days", async () => {
    const tenant = await insertTenant("heartbeat-retention")
    const old = new Date(Date.now() - 40 * DAY)
    const recent = new Date(Date.now() - 30 * DAY)
    for (const [instance, at] of [
      ["gw:old:1", old],
      ["gw:recent:1", recent],
    ] as const) {
      await sql()`
        INSERT INTO "gateway_device_heartbeat" (
          "tenant_id", "instance_id", "window_start", "window_end", "gateway_version", "min_reporting_version", "first_seen_at", "last_seen_at"
        ) VALUES (${tenant}, ${instance}, ${at}, ${at}, '0.1.0', 2, ${at}, ${at})
      `
    }
    await heartbeats.recordGatewayHeartbeat(tenant, heartbeat())
    expect((await rowsOf(tenant)).map((row) => row.instance_id).sort()).toEqual(
      ["gw:old:1", "gw:recent:1", REPLICA_A].sort(),
    )
    expect(await heartbeats.purgeStaleGatewayHeartbeatsBatch(1000)).toBeGreaterThanOrEqual(1)
    expect((await rowsOf(tenant)).map((row) => row.instance_id).sort()).toEqual(["gw:recent:1", REPLICA_A].sort())
  })

  test("the table enforces row level security and the dashboard index exists on the audit trail", async () => {
    const [table] = await sql()`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'gateway_device_heartbeat'
    `
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    const [indexDef] = await sql()`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'audit_tenant_action_created_idx'
    `
    expect(String(indexDef?.indexdef)).toContain("(tenant_id, action, created_at)")
    const [purgeIndex] = await sql()`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'gateway_device_heartbeat_last_seen_idx'
    `
    expect(String(purgeIndex?.indexdef)).toContain("(last_seen_at)")
  })
})
