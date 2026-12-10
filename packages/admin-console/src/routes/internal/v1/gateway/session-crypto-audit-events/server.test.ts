import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { z, ZodError } from "zod"

const mockRequireGatewayService = mock(() => {})
const DEPLOYMENT_TENANT = "a1111111-1111-4111-8111-111111111111"
const mockResolveGatewayTenantId = mock(async () => DEPLOYMENT_TENANT)
const mockInsert = mock(async () => {})

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: mockRequireGatewayService,
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: mockResolveGatewayTenantId,
}))

import * as __actualApiUtils from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ...__actualApiUtils,
}))

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: mockInsert,
    }),
  }),
}))

const { POST } = await import("./+server")
const Receipts = await import("#lib/server/audit-ingest-receipt.ts")
Receipts.useAuditReceiptStore(Receipts.createMemoryAuditReceiptStore())

function makeRequest(body: unknown, key: string | null = freshIdempotencyKey()): Request {
  return new Request("http://localhost/internal/v1/gateway/session-crypto-audit-events", {
    method: "POST",
    headers: {
      Authorization: "Bearer gateway-token",
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
    },
    body: JSON.stringify(body),
  })
}

const baseEvent = {
  subjectUserId: "b2222222-2222-4222-8222-222222222222",
  actorUserId: "b2222222-2222-4222-8222-222222222222",
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "scan",
  initiatedBy: "user",
  sessionsScanned: 10,
  sessionsAffected: 2,
  sessionsPurged: 0,
  messagesUnavailable: 5,
  foldersScanned: 1,
  foldersAffected: 0,
  attachmentsUnavailable: 0,
  sessionIdsSample: [],
  sessionIdsTruncated: false,
}

describe("POST /internal/v1/gateway/session-crypto-audit-events", () => {
  beforeEach(() => {
    mockRequireGatewayService.mockClear()
    mockResolveGatewayTenantId.mockClear()
    mockInsert.mockClear()
  })

  it("persists scan audit with gateway.session_crypto.scan action", async () => {
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalled()
    const payload = mockInsert.mock.calls[0]![0] as {
      action: string
      resource: string
      details: { sessionsAffected?: number; initiatedBy?: string }
    }
    expect(payload.action).toBe("gateway.session_crypto.scan")
    expect((payload as { tenantId?: string }).tenantId).toBe(DEPLOYMENT_TENANT)
    expect(payload.resource).toBe("gateway_session_crypto")
    expect(payload.details.sessionsAffected).toBe(2)
    expect(payload.details.initiatedBy).toBe("user")
  })

  it("persists purge audit with session sample ids", async () => {
    const sessionId = "d4444444-4444-4444-8444-444444444444"
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        action: "purge",
        initiatedBy: "admin_operator",
        operatorEmail: "ops@example.com",
        sessionsPurged: 1,
        sessionIdsSample: [sessionId],
        reason: "kek_rotation_cleanup",
      }),
    } as never)
    expect(res.status).toBe(202)
    const payload = mockInsert.mock.calls[0]![0] as {
      action: string
      actorEmail?: string
      details: { sessionIdsSample?: string[]; reason?: string }
    }
    expect(payload.action).toBe("gateway.session_crypto.purge")
    expect(payload.actorEmail).toBe("ops@example.com")
    expect(payload.details.sessionIdsSample).toEqual([sessionId])
    expect(payload.details.reason).toBe("kek_rotation_cleanup")
  })

  it("returns 400 for invalid action", async () => {
    const res = await POST({
      request: makeRequest({ ...baseEvent, action: "invalid" }),
    } as never)
    expect(res.status).toBe(400)
  })
  it("rejects a body tenant_id with 400 and records nothing", async () => {
    const res = await POST({
      request: makeRequest({ ...baseEvent, tenant_id: "f9999999-9999-4999-8999-999999999999" }),
    } as never)
    expect(res.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
    expect(mockResolveGatewayTenantId).not.toHaveBeenCalled()
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/session-crypto-audit-events",
    (key) => POST({ request: makeRequest(baseEvent, key) } as never),
    (key) => POST({ request: makeRequest({ ...baseEvent, sessionsScanned: 99 }, key) } as never),
  )
})
