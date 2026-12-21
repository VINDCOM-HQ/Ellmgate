import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const mockRequireGatewayService = mock((_request: Request) => {})
const DEPLOYMENT_TENANT = "a1111111-1111-4111-8111-111111111111"
const mockResolveGatewayTenantId = mock(async () => DEPLOYMENT_TENANT)
const mockInsert = mock(async (_values: unknown) => {})
const mockIsAuditTrailLicensed = mock(async (_tenantId: string): Promise<boolean> => true)
const mockRecordGatewayChatMetrics = mock(async (_tenantId: string, _outcome: string) => {})
const mockFullDetail = mock(async (_tenantId: string): Promise<boolean> => true)
mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: mockFullDetail }))
mock.module("#lib/server/agent-caller.ts", () => ({ findAgentCallerUser: async () => ({ id: "test-user" }) }))
mock.module("#lib/server/department-utils.ts", () => ({
  resolvePrimaryDepartmentAt: async () => ({ departmentId: "test-department" }),
}))

mock.module("#lib/server/observability-license.ts", () => ({
  isAuditTrailLicensed: mockIsAuditTrailLicensed,
}))

mock.module("#lib/server/metric-collector.ts", () => ({
  recordGatewayChatMetrics: mockRecordGatewayChatMetrics,
}))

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
  return new Request("http://localhost/internal/v1/gateway/audit-events", {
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
  userId: "b2222222-2222-4222-8222-222222222222",
  requestId: "c3333333-3333-4333-8333-333333333333",
  modelId: "gpt-4",
  providerId: "openai",
  promptTokens: 10,
  completionTokens: 5,
  outcome: "success",
  durationMs: 120,
}

describe("POST /internal/v1/gateway/audit-events", () => {
  beforeEach(() => {
    mockRequireGatewayService.mockReset()
    mockRequireGatewayService.mockImplementation(() => {})
    mockResolveGatewayTenantId.mockClear()
    mockInsert.mockClear()
    mockIsAuditTrailLicensed.mockReset()
    mockIsAuditTrailLicensed.mockImplementation(async () => true)
    mockRecordGatewayChatMetrics.mockClear()
    mockFullDetail.mockReset()
    mockFullDetail.mockImplementation(async () => true)
  })

  it("keeps integration attribution without personal or client-supplied metadata", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        actorEmail: "fixture@example.invalid",
        ipAddress: "192.0.2.4",
        userAgent: "private-client-label",
        integrationKeyId: "d4444444-4444-4444-8444-444444444444",
        authMethod: "integration_key",
        wireUserHash: "a".repeat(64),
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalled()
    const payload = mockInsert.mock.calls[0]![0] as {
      actorEmail: string | null
      ipAddress: string | null
      details: { integrationKeyId?: string; authMethod?: string; wireUserHash?: string; userAgent?: string }
    }
    expect(payload.details.integrationKeyId).toBe("d4444444-4444-4444-8444-444444444444")
    expect(payload.details.authMethod).toBe("integration_key")
    expect(payload.details.wireUserHash).toBeUndefined()
    expect(payload.details.userAgent).toBeUndefined()
    expect(payload.actorEmail).toBeNull()
    expect(payload.ipAddress).toBeNull()
  })

  it("persists session and LLM tool metadata", async () => {
    const sessionId = "e5555555-5555-4555-8555-555555555555"
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sessionId: sessionId,
        llmToolCallCount: 2,
      }),
    } as never)
    expect(res.status).toBe(202)
    const payload = mockInsert.mock.calls[0]![0] as {
      details: { sessionId?: string; llmToolCallCount?: number }
    }
    expect(payload.details.sessionId).toBe(sessionId)
    expect(payload.details.llmToolCallCount).toBe(2)
  })

  it("rejects invalid auth_method", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        authMethod: "api_key",
      }),
    } as never)
    expect(res.status).toBe(400)
  })
  it("stores attachment count and bytes in details", async () => {
    const res = await POST({
      request: makeRequest({ ...baseEvent, attachmentCount: 3, attachmentBytes: 524_288 }),
    } as never)
    expect(res.status).toBe(202)
    const payload = mockInsert.mock.calls[0]![0] as {
      details: { attachmentCount?: number; attachmentBytes?: number }
    }
    expect(payload.details.attachmentCount).toBe(3)
    expect(payload.details.attachmentBytes).toBe(524_288)
  })

  it("records the gateway chat audit row on Community, without the auditTrail licence", async () => {
    mockIsAuditTrailLicensed.mockImplementation(async () => false)
    const res = await POST({ request: makeRequest({ ...baseEvent, recordMetrics: false }) } as never)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ data: { accepted: 1 } })
    expect(mockInsert).toHaveBeenCalledTimes(1)
    expect(mockInsert.mock.calls[0]?.[0]).toMatchObject({
      tenantId: DEPLOYMENT_TENANT,
      action: "gateway.chat.success",
      resource: "llm_chat",
    })
    expect(mockIsAuditTrailLicensed).not.toHaveBeenCalled()
  })

  it("records the audit row and the requested chat metrics without the auditTrail licence", async () => {
    mockIsAuditTrailLicensed.mockImplementation(async () => false)
    const res = await POST({ request: makeRequest({ ...baseEvent, recordMetrics: true }) } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalledTimes(1)
    expect(await res.json()).toEqual({ data: { accepted: 1 } })
    expect(mockRecordGatewayChatMetrics).toHaveBeenCalledWith(DEPLOYMENT_TENANT, "success", expect.any(Date), {
      requestId: baseEvent.requestId,
      departmentId: "test-department",
    })
  })

  it("keeps only the chat outcome detail without the auditTrail licence", async () => {
    mockFullDetail.mockImplementation(async () => false)
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sessionId: "e5555555-5555-4555-8555-555555555555",
        integrationKeyId: "d4444444-4444-4444-8444-444444444444",
        authMethod: "integration_key",
        userAgent: "curl/8",
        wireUserHash: "a".repeat(64),
        llmToolCallCount: 2,
        attachmentCount: 3,
        attachmentBytes: 10,
        recordMetrics: true,
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockFullDetail).toHaveBeenCalledWith(DEPLOYMENT_TENANT)
    const payload = mockInsert.mock.calls[0]![0] as { action: string; details: Record<string, unknown> }
    expect(payload.action).toBe("gateway.chat.success")
    expect(payload.details).toEqual({
      modelId: "gpt-4",
      providerId: "openai",
      integrationKeyId: "d4444444-4444-4444-8444-444444444444",
      authMethod: "integration_key",
      sessionId: "e5555555-5555-4555-8555-555555555555",
    })
    expect(mockRecordGatewayChatMetrics).toHaveBeenCalledTimes(1)
  })

  it("keeps the route free of any audit trail licence gate", async () => {
    const source = await Bun.file(new URL("./+server.ts", import.meta.url)).text()
    expect(source).not.toMatch(
      /isAuditTrailLicensed|licenseFeatureRequired|requireLicenseFeature|observability-license/,
    )
  })

  it("records chat metrics by default for older gateways", async () => {
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(202)
    expect(mockRecordGatewayChatMetrics).toHaveBeenCalledWith(DEPLOYMENT_TENANT, "success", expect.any(Date), {
      requestId: baseEvent.requestId,
      departmentId: "test-department",
    })
  })

  it("skips chat metrics when recordMetrics is false but still inserts the audit row", async () => {
    const res = await POST({ request: makeRequest({ ...baseEvent, recordMetrics: false }) } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalledTimes(1)
    expect(mockRecordGatewayChatMetrics).not.toHaveBeenCalled()
  })

  it("records chat metrics when recordMetrics is true", async () => {
    const res = await POST({ request: makeRequest({ ...baseEvent, recordMetrics: true }) } as never)
    expect(res.status).toBe(202)
    expect(mockRecordGatewayChatMetrics).toHaveBeenCalledTimes(1)
  })

  it.each([
    { attachmentCount: -1 },
    { attachmentCount: 10_001 },
    { attachmentCount: 1.5 },
    { attachmentBytes: -1 },
    { attachmentBytes: 10 * 1024 * 1024 * 1024 + 1 },
    { attachmentBytes: "1024" },
    { recordMetrics: "yes" },
  ])("rejects invalid attachment or metrics fields %p", async (overrides) => {
    const res = await POST({ request: makeRequest({ ...baseEvent, ...overrides }) } as never)
    expect(res.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  it("accepts a five-hour stream with five million tokens each way", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        durationMs: 5 * 3_600_000,
        promptTokens: 5_000_000,
        completionTokens: 5_000_000,
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalledTimes(1)
  })

  it.each([{ durationMs: 86_400_001 }, { promptTokens: 10_000_001 }, { completionTokens: 10_000_001 }])(
    "rejects a duration or token count over the ceiling %p",
    async (overrides) => {
      const res = await POST({ request: makeRequest({ ...baseEvent, ...overrides }) } as never)
      expect(res.status).toBe(400)
      expect(mockInsert).not.toHaveBeenCalled()
    },
  )

  it("rejects a body tenant_id with 400 and records nothing", async () => {
    const res = await POST({
      request: makeRequest({ ...baseEvent, tenant_id: "f9999999-9999-4999-8999-999999999999" }),
    } as never)
    expect(res.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
    expect(mockResolveGatewayTenantId).not.toHaveBeenCalled()
  })

  it("derives the tenant on the server for every accepted event", async () => {
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(202)
    expect(mockResolveGatewayTenantId).toHaveBeenCalledTimes(1)
    const payload = mockInsert.mock.calls[0]![0] as { tenantId: string }
    expect(payload.tenantId).toBe(DEPLOYMENT_TENANT)
  })

  it("returns 401 without gateway service auth", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(401)
    expect(mockInsert).not.toHaveBeenCalled()
    expect(mockIsAuditTrailLicensed).not.toHaveBeenCalled()
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/audit-events",
    (key) => POST({ request: makeRequest(baseEvent, key) } as never),
    (key) => POST({ request: makeRequest({ ...baseEvent, durationMs: 901 }, key) } as never),
  )
})
