import { beforeEach, describe, expect, mock, test } from "bun:test"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const SERVER = "11111111-1111-4111-8111-111111111111"
const USER = "22222222-2222-4222-8222-222222222222"

const recorded: Array<{ tenantId: string; calls: Array<Record<string, unknown>> }> = []
let recordOutcome: Error | null = null

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

mock.module("#lib/server/mcp-tool-call-captures.ts", () => ({
  recordMcpToolCalls: async (tenantId: string, calls: Array<Record<string, unknown>>) => {
    if (recordOutcome) throw recordOutcome
    recorded.push({ tenantId, calls })
    return calls.length
  },
}))

const { POST } = await import("./+server")

type PostEvent = Parameters<typeof POST>[0]

const authorised = `Bearer ${SERVICE_TOKEN}`

function captured(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    occurredAt: "2026-11-28T09:30:00.000Z",
    mcpServerId: SERVER,
    toolName: "search",
    wireName: "jira_search",
    surface: "engine",
    userId: USER,
    outcome: "completed",
    isError: false,
    durationMs: 120,
    payloadsWithheld: false,
    arguments: '{"q":"[REDACTED]"}',
    result: "one result",
    argumentsTruncated: false,
    resultTruncated: false,
    ...overrides,
  }
}

function callPost(body: unknown, authorization?: string, key: string | null = freshIdempotencyKey()) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (authorization) headers.authorization = authorization
  if (key !== null) headers["idempotency-key"] = key
  const request = new Request("http://admin.test/internal/v1/gateway/mcp-tool-calls", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return Promise.resolve(POST({ request, params: {} } as unknown as PostEvent))
}

beforeEach(() => {
  recorded.length = 0
  recordOutcome = null
})

describe("POST /internal/v1/gateway/mcp-tool-calls", () => {
  test("401 without the gateway service token, and nothing is recorded", async () => {
    const response = await callPost({ calls: [captured()] })
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(recorded).toEqual([])
  })

  test("401 with the wrong token", async () => {
    expect((await callPost({ calls: [captured()] }, "Bearer wrong")).status).toBe(401)
    expect(recorded).toEqual([])
  })

  test("records an accepted batch against the deployment tenant", async () => {
    const response = await callPost({ calls: [captured()] }, authorised)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.tenantId).toBe(TENANT)
    expect(recorded[0]?.calls[0]?.toolName).toBe("search")
  })

  test("400 for a withheld call that still carries a payload", async () => {
    const response = await callPost({ calls: [captured({ payloadsWithheld: true })] }, authorised)
    expect(response.status).toBe(400)
    expect(recorded).toEqual([])
  })

  test("400 for an unknown field, a tenant field or an oversized payload", async () => {
    for (const body of [
      { calls: [captured({ tenantId: TENANT })] },
      { calls: [captured()], tenantId: TENANT },
      { calls: [captured({ result: "x".repeat(65_537) })] },
      { calls: [] },
      { calls: Array.from({ length: 5 }, () => captured()) },
    ]) {
      expect((await callPost(body, authorised)).status).toBe(400)
    }
    expect(recorded).toEqual([])
  })

  test("400 for a body that is not JSON", async () => {
    expect((await callPost("{not json", authorised)).status).toBe(400)
  })

  test("a storage failure answers a generic error without echoing the payload", async () => {
    recordOutcome = new Error(`insert failed for ${"one result"}`)
    const response = await callPost({ calls: [captured()] }, authorised)
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain("one result")
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/mcp-tool-calls",
    (key) => callPost({ calls: [captured()] }, authorised, key),
    (key) => callPost({ calls: [captured({ durationMs: 7 })] }, authorised, key),
    () => recorded.length,
  )
})
