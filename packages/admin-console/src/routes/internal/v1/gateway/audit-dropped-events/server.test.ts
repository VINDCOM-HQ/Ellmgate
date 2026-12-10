import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

let gatewayAuthorised = true
const inserted: Array<Record<string, unknown>> = []
const logged: Array<{ message: string; context: Record<string, unknown> }> = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!gatewayAuthorised) throw new ApiError(401, "Unauthorized")
  },
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string, context: Record<string, unknown>) => logged.push({ message, context }),
    warn: () => {},
    info: () => {},
    debug: () => {},
  },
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
const { SYSTEM_AUDIT_ACTOR_ID } = await import("#lib/server/audit-constants.ts")

const TENANT = "a1111111-1111-4111-8111-111111111111"

const baseEvent = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.audit.dropped",
  dropped: 7,
  firstDroppedAt: "2026-12-01T10:00:00.123456Z",
  lastDroppedAt: "2026-12-01T10:30:00Z",
  entries: [
    {
      kind: "chat_outcome",
      reason: "outbox_full",
      dropped: 5,
      firstDroppedAt: "2026-12-01T10:00:00.123456Z",
      lastDroppedAt: "2026-12-01T10:30:00Z",
    },
    {
      kind: "session_retention",
      reason: "undeliverable",
      dropped: 2,
      firstDroppedAt: "2026-12-01T10:10:00Z",
      lastDroppedAt: "2026-12-01T10:20:00Z",
    },
  ],
}

function post(body: unknown, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/audit-dropped-events", {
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
  logged.length = 0
})

describe("POST /internal/v1/gateway/audit-dropped-events", () => {
  it("records one system row with the counts per kind and reason and the drop window", async () => {
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([
      {
        tenantId: TENANT,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        actorEmail: null,
        action: "gateway.audit.dropped",
        resource: "gateway_audit_outbox",
        resourceId: baseEvent.requestId,
        signature: expect.any(String),
        signedAt: expect.any(String),
        ipAddress: "system",
        details: {
          dropped: 7,
          firstDroppedAt: baseEvent.firstDroppedAt,
          lastDroppedAt: baseEvent.lastDroppedAt,
          entries: baseEvent.entries,
        },
      },
    ])
  })

  it("raises one security log line for the first delivery and none for a replay", async () => {
    const key = freshIdempotencyKey()
    expect((await post(baseEvent, key)).status).toBe(202)
    expect((await post(baseEvent, key)).status).toBe(200)
    expect(logged).toEqual([
      {
        message: "the gateway dropped audit events before the console recorded them",
        context: {
          security: true,
          event: "gateway_audit_dropped",
          dropped: 7,
          entries: ["chat_outcome:outbox_full", "session_retention:undeliverable"],
        },
      },
    ])
    expect(inserted).toHaveLength(1)
  })

  it("refuses a caller that is not the gateway service", async () => {
    gatewayAuthorised = false
    const response = await post(baseEvent)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it.each([
    ["another action", { action: "gateway.chat.success" }],
    ["a total that does not add up", { dropped: 8 }],
    ["an event key", { eventKey: "c3333333-3333-4333-8333-333333333333" }],
    ["a user id", { userId: "b2222222-2222-4222-8222-222222222222" }],
    ["a body tenant_id", { tenant_id: "f9999999-9999-4999-8999-999999999999" }],
  ])("rejects %s with 400 and records nothing", async (_label, override) => {
    const response = await post({ ...baseEvent, ...override })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/audit-dropped-events",
  (key) => post(baseEvent, key),
  (key) =>
    post({ ...baseEvent, dropped: 8, entries: [{ ...baseEvent.entries[0], dropped: 6 }, baseEvent.entries[1]] }, key),
  () => inserted.length,
)
