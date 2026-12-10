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

const baseEvent = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.session.delete",
  userId: USER,
  sessionsDeleted: 1,
  sharedCopiesRemoved: 1,
  scope: "one",
}

function post(body: unknown, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/session-delete-audit-events", {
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

describe("POST /internal/v1/gateway/session-delete-audit-events", () => {
  it("records the deleting person as the actor with counts only", async () => {
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([
      {
        tenantId: TENANT,
        actorId: USER,
        actorEmail: null,
        action: "gateway.session.delete",
        resource: "gateway_session",
        resourceId: baseEvent.requestId,
        signature: expect.any(String),
        signedAt: expect.any(String),
        ipAddress: "system",
        details: { scope: "one", sessionsDeleted: 1, sharedCopiesRemoved: 1 },
      },
    ])
  })

  it("records a delete of every chat", async () => {
    const response = await post({ ...baseEvent, scope: "all", sessionsDeleted: 12, sharedCopiesRemoved: 0 })
    expect(response.status).toBe(202)
    expect(inserted[0]?.details).toEqual({ scope: "all", sessionsDeleted: 12, sharedCopiesRemoved: 0 })
  })

  it("refuses a caller that is not the gateway service", async () => {
    gatewayAuthorised = false
    const response = await post(baseEvent)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it.each([
    ["another action", { action: "gateway.session_retention.purge" }],
    ["an unknown scope", { scope: "folder" }],
    ["a non-uuid user", { userId: "not-a-uuid" }],
    ["a negative count", { sessionsDeleted: -1 }],
    ["a negative shared copy count", { sharedCopiesRemoved: -1 }],
    ["a chat title", { title: "Merger plan" }],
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
  "POST /internal/v1/gateway/session-delete-audit-events",
  (key) => post(baseEvent, key),
  (key) => post({ ...baseEvent, sessionsDeleted: baseEvent.sessionsDeleted + 1 }, key),
  () => inserted.length,
)
