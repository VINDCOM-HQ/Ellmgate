import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

let gatewayCaller: "service" | "missing" | "wrong" = "service"
const detail = { full: true }

mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: async () => detail.full }))
const inserted: Array<Record<string, unknown>> = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (gatewayCaller === "missing") throw new ApiError(401, "Unauthorized")
    if (gatewayCaller === "wrong") throw new ApiError(403, "Forbidden")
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
const KEY = "f6666666-6666-4666-8666-666666666666"

type ApprovalEvent = {
  approvalId: string
  requestId: string
  action: string
  userId: string
  sessionId: string | null
  toolName: string
  serverName: string
  authMethod: string
  integrationKeyId: string | null
  occurredAt: string
}

const baseEvent: ApprovalEvent = {
  approvalId: "e5555555-5555-4555-8555-555555555555",
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.tool_approval.allowed_once",
  userId: USER,
  sessionId: "d4444444-4444-4444-8444-444444444444",
  toolName: "github_create_issue",
  serverName: "github",
  authMethod: "oidc",
  integrationKeyId: null,
  occurredAt: "2026-11-30T03:00:00.123456789Z",
}

function post(body: unknown, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/tool-approval-audit-events", {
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

function expectedRow(event: ApprovalEvent) {
  return {
    tenantId: TENANT,
    actorId: event.userId,
    actorEmail: null,
    action: event.action,
    resource: "gateway_tool_approval",
    resourceId: event.approvalId,
    signature: expect.any(String),
    signedAt: expect.any(String),
    ipAddress: "system",
    details: {
      requestId: event.requestId,
      sessionId: event.sessionId,
      toolName: event.toolName,
      serverName: event.serverName,
      authMethod: event.authMethod,
      integrationKeyId: event.integrationKeyId,
      occurredAt: event.occurredAt,
    },
  }
}

beforeEach(() => {
  gatewayCaller = "service"
  detail.full = true
  inserted.length = 0
})

describe("POST /internal/v1/gateway/tool-approval-audit-events", () => {
  it("records the decision against the person and the resolved tenant", async () => {
    const response = await post(baseEvent, baseEvent.approvalId)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([expectedRow(baseEvent)])
  })

  it.each([
    "gateway.tool_approval.allowed_for_session",
    "gateway.tool_approval.denied",
    "gateway.tool_approval.timed_out",
    "gateway.tool_approval.abandoned",
  ])("records %s as its own action", async (action) => {
    const response = await post({ ...baseEvent, action })
    expect(response.status).toBe(202)
    expect(inserted).toEqual([expectedRow({ ...baseEvent, action })])
  })

  it("records an unavailable approval for an integration key with no session", async () => {
    const event: ApprovalEvent = {
      ...baseEvent,
      action: "gateway.tool_approval.unavailable",
      authMethod: "integration_key",
      sessionId: null,
      integrationKeyId: KEY,
    }
    const response = await post(event)
    expect(response.status).toBe(202)
    expect(inserted).toEqual([expectedRow(event)])
  })

  it("stores only the declared detail fields", async () => {
    await post(baseEvent)
    const details = (inserted[0]?.details ?? {}) as Record<string, unknown>
    expect(Object.keys(details).sort()).toEqual(
      ["authMethod", "integrationKeyId", "occurredAt", "requestId", "serverName", "sessionId", "toolName"].sort(),
    )
  })

  it("stores the refusal class and block counts of a repeated block in every edition", async () => {
    detail.full = false
    const event = {
      ...baseEvent,
      action: "gateway.tool_approval.repeated_block",
      refusalClass: "file_delete",
      blocks: 5,
      blockLimit: 5,
    }
    const response = await post(event)
    expect(response.status).toBe(202)
    const details = (inserted[0]?.details ?? {}) as Record<string, unknown>
    expect(details.refusalClass).toBe("file_delete")
    expect(details.blocks).toBe(5)
    expect(details.blockLimit).toBe(5)
    expect(details.serverName).toBeUndefined()
  })

  it("records an unavailable session block counter with no tool or server", async () => {
    const event = {
      ...baseEvent,
      action: "gateway.tool_approval.block_count_unavailable",
      toolName: null,
      serverName: null,
    }
    const response = await post(event)
    expect(response.status).toBe(202)
    expect(inserted).toHaveLength(1)
    expect(inserted[0]?.action).toBe("gateway.tool_approval.block_count_unavailable")
    const details = (inserted[0]?.details ?? {}) as Record<string, unknown>
    expect(details.toolName).toBeNull()
    expect(details.serverName ?? null).toBeNull()
    expect(details.sessionId).toBe(baseEvent.sessionId)
    expect(details.refusalClass).toBeUndefined()
  })

  it("rejects an unavailable block counter that names a tool", async () => {
    const response = await post({ ...baseEvent, action: "gateway.tool_approval.block_count_unavailable" })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })

  it("leaves the MCP server name out without the auditTrail licence", async () => {
    detail.full = false
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    const details = (inserted[0]?.details ?? {}) as Record<string, unknown>
    expect(Object.keys(details).sort()).toEqual(
      ["authMethod", "integrationKeyId", "occurredAt", "requestId", "sessionId", "toolName"].sort(),
    )
    expect(inserted[0]?.action).toBe(baseEvent.action)
  })

  it("refuses a request with no service bearer", async () => {
    gatewayCaller = "missing"
    const response = await post(baseEvent)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it("refuses a caller presenting the wrong service bearer", async () => {
    gatewayCaller = "wrong"
    const response = await post(baseEvent)
    expect(response.status).toBe(403)
    expect(inserted).toEqual([])
  })

  it.each([
    ["an unknown action", { action: "gateway.tool_approval.approved" }],
    ["a chat action", { action: "gateway.chat.success" }],
    ["an unknown field", { arguments: { repo: "secret" } }],
    ["a body tenant_id", { tenant_id: "f9999999-9999-4999-8999-999999999999" }],
    ["a non-uuid approval id", { approvalId: "approval-1" }],
    ["a non-uuid request id", { requestId: "request-1" }],
    ["a non-uuid user", { userId: "user-1" }],
    ["a non-uuid session", { sessionId: "session-1" }],
    ["a non-uuid integration key", { integrationKeyId: "key-1" }],
    ["an unknown auth method", { authMethod: "api_key" }],
    ["an empty tool name", { toolName: "" }],
    ["an overlong server name", { serverName: "s".repeat(257) }],
    ["a timestamp that is not RFC 3339", { occurredAt: "yesterday" }],
    ["an epoch timestamp", { occurredAt: 1_764_471_600_000 }],
  ])("rejects %s with 400 and records nothing", async (_label, override) => {
    const response = await post({ ...baseEvent, ...override })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })

  it("rejects a body missing the nullable session field", async () => {
    const withoutSession = Object.fromEntries(Object.entries(baseEvent).filter(([key]) => key !== "sessionId"))
    const response = await post(withoutSession)
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/tool-approval-audit-events",
  (key) => post(baseEvent, key),
  (key) => post({ ...baseEvent, action: "gateway.tool_approval.denied" }, key),
  () => inserted.length,
)
