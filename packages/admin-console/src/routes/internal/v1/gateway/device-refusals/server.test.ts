import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import type { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"

const SERVICE_TOKEN = "s".repeat(40)
const TENANT = "11111111-1111-4111-8111-111111111111"
const EVENT = {
  userId: "a1b2c3d4-0000-4000-8000-00000000a001",
  reason: "revoked",
  enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
  userKeyId: "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
  occurredAt: "2027-01-15T08:00:00.000Z",
  outcome: "refused",
  count: 1,
}

const envState: { GATEWAY_TO_CONSOLE_TOKEN?: string } = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const recorded: Array<{ tenantId: string; events: GatewayDeviceRefusals.Event[] }> = []
let knownUsers = 1
let rateAllowed = true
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
mock.module("#lib/server/enrollment/gateway-device-refusals.ts", () => ({
  recordGatewayDeviceRefusals: async (tenantId: string, events: GatewayDeviceRefusals.Event[]) => {
    recorded.push({ tenantId, events })
    return Math.min(knownUsers, events.length)
  },
}))

const { POST } = await import("./+server")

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
  const request = new Request("https://console.example.com/internal/v1/gateway/device-refusals", {
    method: "POST",
    headers,
    body: text,
  })
  return POST({ request } as never)
}

beforeEach(() => {
  envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
  recorded.length = 0
  knownUsers = 1
  rateAllowed = true
  rateCalls.length = 0
})

afterAll(() => mock.restore())

describe("POST /internal/v1/gateway/device-refusals", () => {
  it("records the batch under the configured deployment tenant", async () => {
    const res = await call({ events: [EVENT] })
    expect(res.status).toBe(202)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ data: { accepted: 1, rejected: 0 } })
    expect(recorded).toEqual([{ tenantId: TENANT, events: [EVENT] }])
  })

  it("is rate limited per gateway address and overall after the service token is checked", async () => {
    rateAllowed = false
    const res = await call({ events: [EVENT] })
    expect(res.status).toBe(429)
    expect(recorded).toEqual([])
    expect(rateCalls).toEqual([{ action: "gateway-refusals", address: "10.0.0.5", global: true }])
    rateCalls.length = 0
    expect((await call({ events: [EVENT] }, "Bearer wrong")).status).toBe(401)
    expect(rateCalls).toEqual([])
  })

  it("reports events for users outside the deployment as rejected", async () => {
    knownUsers = 0
    expect(await (await call({ events: [EVENT] })).json()).toEqual({ data: { accepted: 0, rejected: 1 } })
  })

  it("requires the gateway service token and ignores browser sessions", async () => {
    expect((await call({ events: [EVENT] }, null)).status).toBe(401)
    expect((await call({ events: [EVENT] }, "Bearer wrong")).status).toBe(401)
    expect((await call({ events: [EVENT] }, null, "__session=abc")).status).toBe(401)
    envState.GATEWAY_TO_CONSOLE_TOKEN = undefined
    expect((await call({ events: [EVENT] })).status).toBe(503)
    expect(recorded).toEqual([])
  })

  it("refuses malformed, oversized and out-of-contract batches without recording anything", async () => {
    expect((await call("not json")).status).toBe(400)
    expect((await call({ events: [] })).status).toBe(400)
    expect((await call({ events: [{ ...EVENT, reason: "because" }] })).status).toBe(400)
    expect((await call({ events: [{ ...EVENT, bearer: "secret" }] })).status).toBe(400)
    expect((await call({ events: [EVENT], padding: "x".repeat(70 * 1024) })).status).toBe(413)
    expect(recorded).toEqual([])
  })

  it("accepts report-mode and aggregated refusal records", async () => {
    const wouldRefuse = {
      ...EVENT,
      reason: "no_device",
      enrollmentId: null,
      userKeyId: null,
      outcome: "would_refuse",
      client: { issuer: "enterprise", clientId: "ellmgate-tui" },
      count: 1,
    }
    const tail = {
      ...EVENT,
      outcome: "refused",
      count: 40,
      lastOccurredAt: "2027-01-15T08:09:00.000Z",
    }
    const res = await call({ events: [wouldRefuse, tail] })
    expect(res.status).toBe(202)
    expect(recorded[0]?.events).toEqual([wouldRefuse, tail] as GatewayDeviceRefusals.Event[])
  })

  it("refuses report-mode and aggregated records outside the shared contract", async () => {
    const cases = [
      { ...EVENT, outcome: "would_refuse" },
      { ...EVENT, outcome: "admitted" },
      { ...EVENT, count: 0 },
      { ...EVENT, count: 1_000_001 },
      { ...EVENT, client: { issuer: "local", clientId: "has space" } },
      { ...EVENT, client: { issuer: "local", clientId: "ellmgate-tui", email: "a@example.com" } },
      { ...EVENT, count: 2, lastOccurredAt: "2027-01-15T07:00:00.000Z" },
    ]
    for (const event of cases) expect((await call({ events: [event] })).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("never echoes request content in an error", async () => {
    const res = await call({ events: [{ ...EVENT, userId: "<script>alert(1)</script>" }] })
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain("<script>")
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/device-refusals",
    (key) => call({ events: [EVENT] }, `Bearer ${SERVICE_TOKEN}`, undefined, key),
    (key) =>
      call(
        { events: [{ ...EVENT, occurredAt: "2027-01-15T08:00:01.000Z" }] },
        `Bearer ${SERVICE_TOKEN}`,
        undefined,
        key,
      ),
    () => recorded.length,
  )
})
