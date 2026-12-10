import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

let gatewayAuthorised = true
const inserted: Array<Record<string, unknown>> = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!gatewayAuthorised) throw new ApiError(401, "Unauthorized")
  },
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        inserted.push(values)
      },
    }),
  }),
}))

const { POST } = await import("./+server")
const Receipts = await import("#lib/server/audit-ingest-receipt.ts")
Receipts.useAuditReceiptStore(Receipts.createMemoryAuditReceiptStore())

const TENANT = "a1111111-1111-4111-8111-111111111111"
const USER = "b2222222-2222-4222-8222-222222222222"
const SESSION = "d4444444-4444-4444-8444-444444444444"

const baseEvent = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.session.download",
  userId: USER,
  sessionId: SESSION,
  messages: 6,
  format: "markdown",
}

function post(body: unknown, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/session-download-audit-events", {
      method: "POST",
      headers: {
        authorization: "Bearer gateway-token",
        "content-type": "application/json",
        ...(key === null ? {} : { "idempotency-key": key }),
      },
      body: JSON.stringify(body),
    }),
  } as never)
}

beforeEach(() => {
  gatewayAuthorised = true
  inserted.length = 0
})

describe("POST /internal/v1/gateway/session-download-audit-events", () => {
  it("records the downloading person as the actor with the chat id and counts only", async () => {
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([
      {
        tenantId: TENANT,
        actorId: USER,
        actorEmail: null,
        action: "gateway.session.download",
        resource: "gateway_session",
        resourceId: SESSION,
        signature: expect.any(String),
        signedAt: expect.any(String),
        ipAddress: "system",
        details: { requestId: baseEvent.requestId, messages: 6, format: "markdown" },
      },
    ])
  })

  it("records a download of an empty chat", async () => {
    const response = await post({ ...baseEvent, messages: 0 })
    expect(response.status).toBe(202)
    expect(inserted[0]?.details).toEqual({ requestId: baseEvent.requestId, messages: 0, format: "markdown" })
  })

  it("refuses a caller that is not the gateway service", async () => {
    gatewayAuthorised = false
    const response = await post(baseEvent)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it.each([
    ["another action", { action: "gateway.session.delete" }],
    ["an unknown format", { format: "pdf" }],
    ["a non-uuid user", { userId: "not-a-uuid" }],
    ["a non-uuid session", { sessionId: "chat-1" }],
    ["a negative message count", { messages: -1 }],
    ["a chat title", { title: "Merger plan" }],
    ["chat content", { content: "secret" }],
    ["a body tenant_id", { tenant_id: "f9999999-9999-4999-8999-999999999999" }],
  ])("rejects %s with 400 and records nothing", async (_label, override) => {
    const response = await post({ ...baseEvent, ...override })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })

  it("never stores a title or chat content in the audit row", async () => {
    await post(baseEvent)
    const row = JSON.stringify(inserted)
    expect(row).not.toContain("title")
    expect(row).not.toContain("content")
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/session-download-audit-events",
  (key) => post(baseEvent, key),
  (key) => post({ ...baseEvent, messages: baseEvent.messages + 1 }, key),
  () => inserted.length,
)
