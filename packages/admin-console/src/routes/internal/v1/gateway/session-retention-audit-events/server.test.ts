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
const { SYSTEM_AUDIT_ACTOR_ID } = await import("#lib/server/audit-constants.ts")

const TENANT = "a1111111-1111-4111-8111-111111111111"
const USER_A = "b2222222-2222-4222-8222-222222222222"
const USER_B = "d4444444-4444-4444-8444-444444444444"

const baseEvent = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.session_retention.purge",
  initiatedBy: "system",
  cutoff: "2026-09-04T03:00:00.123456789Z",
  retentionDays: 30,
  sessionsPurged: 7,
  users: [
    { userId: USER_A, sessionsPurged: 5 },
    { userId: USER_B, sessionsPurged: 2 },
  ],
  usersTruncated: false,
}

function post(body: unknown, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/session-retention-audit-events", {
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

describe("POST /internal/v1/gateway/session-retention-audit-events", () => {
  it("records a system purge with per-user counts against the resolved tenant", async () => {
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([
      {
        tenantId: TENANT,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        actorEmail: null,
        action: "gateway.session_retention.purge",
        resource: "gateway_session_retention",
        resourceId: baseEvent.requestId,
        signature: expect.any(String),
        signedAt: expect.any(String),
        ipAddress: "system",
        details: {
          initiatedBy: "system",
          cutoff: baseEvent.cutoff,
          retentionDays: 30,
          sessionsPurged: 7,
          users: [
            { userId: USER_A, sessionsPurged: 5 },
            { userId: USER_B, sessionsPurged: 2 },
          ],
          usersTruncated: false,
        },
      },
    ])
  })

  it("refuses a caller that is not the gateway service", async () => {
    gatewayAuthorised = false
    const response = await post(baseEvent)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it.each([
    ["another action", { action: "gateway.chat.success" }],
    ["a user initiator", { initiatedBy: "user" }],
    ["a non-uuid user", { users: [{ userId: "not-a-uuid", sessionsPurged: 1 }] }],
    ["a negative count", { sessionsPurged: -1 }],
    ["a zero retention", { retentionDays: 0 }],
    ["a cutoff that is not a timestamp", { cutoff: "yesterday" }],
    ["a body tenant_id", { tenant_id: "f9999999-9999-4999-8999-999999999999" }],
    ["too many users", { users: Array.from({ length: 1001 }, () => ({ userId: USER_A, sessionsPurged: 1 })) }],
  ])("rejects %s with 400 and records nothing", async (_label, override) => {
    const response = await post({ ...baseEvent, ...override })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/session-retention-audit-events",
  (key) => post(baseEvent, key),
  (key) => post({ ...baseEvent, sessionsPurged: baseEvent.sessionsPurged + 1 }, key),
  () => inserted.length,
)
