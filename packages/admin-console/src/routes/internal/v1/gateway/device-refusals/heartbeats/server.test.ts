import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../../test/helpers/ingest-idempotency"

const SERVICE_TOKEN = "s".repeat(40)
const TENANT = "11111111-1111-4111-8111-111111111111"
const FIXTURE = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dir,
      "../../../../../../../../platform-core/test/fixtures/enrollment/gateway-device-heartbeat.json",
    ),
    "utf8",
  ),
) as { valid: Array<{ heartbeat: GatewayDeviceHeartbeat.Heartbeat }> }
const NOW = Date.now()
const HEARTBEAT = {
  ...FIXTURE.valid[0]?.heartbeat,
  windowStart: new Date(NOW - 600_000).toISOString(),
  windowEnd: new Date(NOW).toISOString(),
}

const envState: { GATEWAY_TO_CONSOLE_TOKEN?: string } = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const recorded: Array<{ tenantId: string; heartbeat: GatewayDeviceHeartbeat.Heartbeat }> = []
let rateAllowed = true
let storeFails = false
let storeOutcome: "accepted" | "instance_limit" | "window_limit" = "accepted"
const warnings: Array<{ message: string; fields: unknown }> = []
const audited: Array<{ tenantId: string; instanceId: string }> = []
const rateCalls: Array<Record<string, unknown>> = []

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "10.0.0.5",
  allowEnrollmentRequest: async (action: string, keys: Record<string, unknown>) => {
    rateCalls.push({ action, ...keys })
    return rateAllowed
  },
}))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
mock.module("#lib/server/enrollment/gateway-device-heartbeat.ts", () => ({
  HEARTBEAT_INSTANCE_CAP: 200,
  HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR: 12,
  recordGatewayHeartbeat: async (tenantId: string, heartbeat: GatewayDeviceHeartbeat.Heartbeat) => {
    if (storeFails) throw new Error("connection refused at 10.0.0.9:5432")
    recorded.push({ tenantId, heartbeat })
    return storeOutcome
  },
  auditHeartbeatInstanceCap: async (tenantId: string, instanceId: string) => {
    audited.push({ tenantId, instanceId })
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    warn: (message: string, fields: unknown) => warnings.push({ message, fields }),
    error: () => {},
    debug: () => {},
  },
}))

const route = await import("./+server")

function call(
  body: unknown,
  authorization: string | null = `Bearer ${SERVICE_TOKEN}`,
  cookie?: string,
  key: string | null = freshIdempotencyKey(),
) {
  const headers = new Headers({ "content-type": "application/json" })
  if (authorization) headers.set("authorization", authorization)
  if (key !== null) headers.set("idempotency-key", key)
  if (cookie) headers.set("cookie", cookie)
  const text = typeof body === "string" ? body : JSON.stringify(body)
  const request = new Request("https://console.example.com/internal/v1/gateway/device-refusals/heartbeats", {
    method: "POST",
    headers,
    body: text,
  })
  return route.POST({ request } as never)
}

beforeEach(() => {
  envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
  recorded.length = 0
  rateAllowed = true
  storeFails = false
  storeOutcome = "accepted"
  warnings.length = 0
  audited.length = 0
  rateCalls.length = 0
})

afterAll(() => mock.restore())

describe("POST /internal/v1/gateway/device-refusals/heartbeats", () => {
  it("stores the heartbeat under the configured deployment tenant", async () => {
    const res = await call(HEARTBEAT)
    expect(res.status).toBe(202)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ data: { accepted: 1 } })
    expect(recorded).toEqual([{ tenantId: TENANT, heartbeat: HEARTBEAT as GatewayDeviceHeartbeat.Heartbeat }])
  })

  it("serves POST only", () => {
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["POST"])
  })

  it("requires the gateway service token and ignores browser sessions", async () => {
    expect((await call(HEARTBEAT, null)).status).toBe(401)
    expect((await call(HEARTBEAT, "Bearer wrong")).status).toBe(401)
    expect((await call(HEARTBEAT, null, "__session=abc")).status).toBe(401)
    envState.GATEWAY_TO_CONSOLE_TOKEN = undefined
    expect((await call(HEARTBEAT)).status).toBe(503)
    expect(recorded).toEqual([])
    expect(rateCalls).toEqual([])
  })

  it("is rate limited per gateway address and overall after the service token is checked", async () => {
    rateAllowed = false
    const res = await call(HEARTBEAT)
    expect(res.status).toBe(429)
    expect(recorded).toEqual([])
    expect(rateCalls).toEqual([{ action: "gateway-heartbeat", address: "10.0.0.5", global: true }])
  })

  it("refuses malformed, oversized and out-of-contract heartbeats without storing anything", async () => {
    expect((await call("not json")).status).toBe(400)
    expect((await call({ ...HEARTBEAT, tenantId: TENANT })).status).toBe(400)
    expect((await call({ ...HEARTBEAT, refused: -1 })).status).toBe(400)
    expect((await call({ ...HEARTBEAT, instanceId: "a b" })).status).toBe(400)
    expect((await call({ ...HEARTBEAT, padding: "x".repeat(5 * 1024) })).status).toBe(413)
    expect(recorded).toEqual([])
  })

  it("never echoes request content or a storage error", async () => {
    const markup = await call({ ...HEARTBEAT, gatewayVersion: "<script>alert(1)</script>" })
    expect(markup.status).toBe(400)
    expect(await markup.text()).not.toContain("<script>")
    storeFails = true
    const failed = await call(HEARTBEAT)
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain("10.0.0.9")
  })

  it("refuses a new gateway instance beyond the hourly cap with a logged and audited warning", async () => {
    storeOutcome = "instance_limit"
    const res = await call(HEARTBEAT)
    expect(res.status).toBe(429)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("heartbeat_instance_limit")
    expect(warnings.map((w) => w.message)).toContain("gateway heartbeat refused: too many gateway instances this hour")
    expect(audited).toEqual([{ tenantId: TENANT, instanceId: HEARTBEAT?.instanceId ?? "" }])
  })

  it("refuses an instance opening too many windows this hour with a logged warning", async () => {
    storeOutcome = "window_limit"
    const res = await call(HEARTBEAT)
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("heartbeat_window_limit")
    expect(warnings.map((w) => w.message)).toContain("gateway heartbeat refused: too many windows from one instance")
    expect(audited).toEqual([])
  })

  it.each([
    [
      "a window ending more than five minutes ahead of the console clock",
      { windowEnd: new Date(Date.now() + 6 * 60_000).toISOString() },
    ],
    [
      "a window starting before the longest window the gateway may carry",
      {
        windowStart: new Date(Date.now() - 30 * 86_400_000 - 6 * 60_000).toISOString(),
        windowEnd: new Date(Date.now() - 29 * 86_400_000).toISOString(),
      },
    ],
  ])("refuses %s with 400 before storing anything", async (_name, overrides) => {
    const res = await call({ ...HEARTBEAT, ...overrides })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("heartbeat_window_out_of_range")
    expect(recorded).toEqual([])
  })

  it("accepts a window ending just inside the clock tolerance", async () => {
    const res = await call({ ...HEARTBEAT, windowEnd: new Date(Date.now() + 4 * 60_000).toISOString() })
    expect(res.status).toBe(202)
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/device-refusals/heartbeats",
  (key) => call(HEARTBEAT, `Bearer ${SERVICE_TOKEN}`, undefined, key),
  (key) => call({ ...HEARTBEAT, gatewayVersion: "9.9.9" }, `Bearer ${SERVICE_TOKEN}`, undefined, key),
  () => recorded.length,
)
