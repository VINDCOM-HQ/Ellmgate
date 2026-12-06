import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { z, ZodError } from "zod"

const mockRequireGatewayService = mock(() => {})
const DEPLOYMENT_TENANT = "a1111111-1111-4111-8111-111111111111"
const mockResolveGatewayTenantId = mock(async () => DEPLOYMENT_TENANT)
const mockInsert = mock(async () => {})
const mockExport = mock(() => {})
let exportLicensed = false
mock.module("#lib/server/otlp-export.ts", () => ({ enqueueOtlpSpans: mockExport }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: { siemExport: exportLicensed } }),
  getFeatureAccess: () => (exportLicensed ? "available" : "needs_enterprise"),
}))
mock.module("#lib/server/operational-log-limits.ts", () => ({ consumeGatewayLogAllowance: async () => {} }))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: mockRequireGatewayService,
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: mockResolveGatewayTenantId,
}))

import * as __actualApiUtils from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ...__actualApiUtils,
  safeTableFallback:
    <T>(fallback: T) =>
    () =>
      fallback,
}))

let mockSecurityRows: Array<{ tenantId: string; storeTraceSpans: boolean; allowOpenTelemetryExport?: boolean }> = []

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          catch: () => Promise.resolve(mockSecurityRows),
        }),
      }),
    }),
    insert: () => ({
      values: (...args: unknown[]) => ({ onConflictDoNothing: () => mockInsert(...args) }),
    }),
  }),
}))

const { POST } = await import("./+server")

const REQUEST_ATTRIBUTES = { requestId: "22222222-2222-4222-8222-222222222222", outcome: "success" }

function makeRequest(body: unknown, key: string | null = freshIdempotencyKey()): Request {
  return new Request("http://localhost/internal/v1/gateway/trace-spans", {
    method: "POST",
    headers: {
      Authorization: "Bearer gateway-token",
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
    },
    body: JSON.stringify(body),
  })
}

describe("POST /internal/v1/gateway/trace-spans", () => {
  beforeEach(() => {
    mockRequireGatewayService.mockClear()
    mockResolveGatewayTenantId.mockClear()
    mockInsert.mockClear()
    mockExport.mockClear()
    exportLicensed = false
    mockSecurityRows = [{ tenantId: DEPLOYMENT_TENANT, storeTraceSpans: true }]
  })

  it("exports metadata only with active entitlement and explicit opt in", async () => {
    const body = {
      spans: [
        {
          traceId: "1".repeat(32),
          spanId: "2".repeat(16),
          name: "chat.request",
          startedAt: new Date().toISOString(),
          status: "ok",
          attributes: REQUEST_ATTRIBUTES,
        },
      ],
    }
    mockSecurityRows = [{ tenantId: DEPLOYMENT_TENANT, storeTraceSpans: false, allowOpenTelemetryExport: true }]
    await POST({ request: makeRequest(body) } as never)
    expect(mockExport).not.toHaveBeenCalled()
    exportLicensed = true
    await POST({ request: makeRequest(body) } as never)
    expect(mockExport).toHaveBeenCalledTimes(1)
    expect(mockInsert).not.toHaveBeenCalled()
    mockSecurityRows = [{ ...mockSecurityRows[0]!, allowOpenTelemetryExport: false }]
    await POST({ request: makeRequest(body) } as never)
    expect(mockExport).toHaveBeenCalledTimes(1)
  })

  it("refuses free-form and snake_case attributes and stores nothing", async () => {
    const attempts = [
      { authorization: "Bearer secret-value", prompt: "private message" },
      { request_id: REQUEST_ATTRIBUTES.requestId, outcome: "success", prompt_tokens: 12 },
      { ...REQUEST_ATTRIBUTES, huge: "x".repeat(20_000) },
    ]
    for (const attributes of attempts) {
      const res = await POST({
        request: makeRequest({
          spans: [
            {
              traceId: "0123456789abcdef0123456789abcdef",
              spanId: "0123456789abcdef",
              name: "chat.request",
              startedAt: new Date().toISOString(),
              status: "ok",
              attributes,
            },
          ],
        }),
      } as never)
      expect(res.status).toBe(400)
    }
    expect(mockInsert).not.toHaveBeenCalled()
  })

  it("stores the closed model attributes of a chat span", async () => {
    const attributes = {
      ...REQUEST_ATTRIBUTES,
      modelId: "gpt-5",
      providerId: "openai",
      promptTokens: 12,
      completionTokens: 3,
      measurementSource: "reported",
      attachmentCount: 0,
    }
    const startedAt = new Date(Date.now() - 1_000).toISOString()
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "0123456789abcdef0123456789abcdef",
            spanId: "0123456789abcdef",
            name: "chat.request",
            startedAt,
            status: "ok",
            attributes,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    const [rows] = mockInsert.mock.calls[0] as unknown as [Array<{ attributes: unknown; startTime: Date }>]
    expect(rows[0]?.attributes).toEqual(attributes)
    expect(rows[0]?.startTime.toISOString()).toBe(startedAt)
  })

  it("stores spans by default when the tenant has no security row", async () => {
    mockSecurityRows = []
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef",
            name: "chat.request",
            startedAt: "2026-06-17T12:00:00.000Z",
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ data: { accepted: 1 } })
    expect(mockInsert).toHaveBeenCalledTimes(1)
  })

  it("accepts a five-hour span and rejects one over a day", async () => {
    const span = (durationMs: number) => ({
      spans: [
        {
          traceId: "c3333333-3333-4333-8333-333333333333",
          spanId: "0123456789abcdef",
          name: "chat.request",
          startedAt: "2026-06-17T12:00:00.000Z",
          durationMs: durationMs,
          status: "ok",
          attributes: REQUEST_ATTRIBUTES,
        },
      ],
    })
    const accepted = await POST({ request: makeRequest(span(5 * 3_600_000)) } as never)
    expect(accepted.status).toBe(202)
    expect(mockInsert).toHaveBeenCalledTimes(1)
    const rejected = await POST({ request: makeRequest(span(86_400_001)) } as never)
    expect(rejected.status).toBe(400)
    expect(mockInsert).toHaveBeenCalledTimes(1)
  })

  it("drops spans for a tenant that turned span storage off", async () => {
    mockSecurityRows = [{ tenantId: DEPLOYMENT_TENANT, storeTraceSpans: false }]
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef0123456789abcdef",
            name: "chat.request",
            startedAt: "2026-06-17T12:00:00.000Z",
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ data: { accepted: 0 } })
    expect(mockInsert).not.toHaveBeenCalled()
  })

  it("accepts gateway UTC timestamps with fractional seconds", async () => {
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef0123456789abcdef",
            name: "chat.request",
            startedAt: "2026-06-17T12:00:00.123456789Z",
            endedAt: "2026-06-17T12:00:01.987654321Z",
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalled()
  })

  it("refuses a window with an offset or under the old field names", async () => {
    const base = {
      traceId: "c3333333-3333-4333-8333-333333333333",
      spanId: "0123456789abcdef0123456789abcdef",
      name: "chat.request",
      status: "ok",
      attributes: REQUEST_ATTRIBUTES,
    }
    const offset = await POST({
      request: makeRequest({ spans: [{ ...base, startedAt: "2026-06-17T12:00:00.123+00:00" }] }),
    } as never)
    expect(offset.status).toBe(400)
    const renamed = await POST({
      request: makeRequest({ spans: [{ ...base, startTime: "2026-06-17T12:00:00.000Z" }] }),
    } as never)
    expect(renamed.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
  })

  it("accepts root span with parent_span_id null and child span", async () => {
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef0123456789abcdef",
            parentSpanId: null,
            name: "chat.request",
            kind: "server",
            serviceName: "gateway",
            startedAt: "2026-06-17T12:00:00.000Z",
            endedAt: "2026-06-17T12:00:01.000Z",
            durationMs: 1000,
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "fedcba9876543210fedcba9876543210",
            parentSpanId: "0123456789abcdef0123456789abcdef",
            name: "provider.stream",
            kind: null,
            endedAt: null,
            status: "ok",
            startedAt: "2026-06-17T12:00:00.000Z",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockInsert).toHaveBeenCalled()
  })
  it("rejects a span carrying tenant_id with 400 and stores nothing", async () => {
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            tenant_id: "f9999999-9999-4999-8999-999999999999",
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef",
            name: "chat.request",
            startedAt: "2026-06-17T12:00:00.000Z",
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(400)
    expect(mockInsert).not.toHaveBeenCalled()
    expect(mockResolveGatewayTenantId).not.toHaveBeenCalled()
  })

  it("stores every span against the server-derived deployment tenant", async () => {
    const res = await POST({
      request: makeRequest({
        spans: [
          {
            traceId: "c3333333-3333-4333-8333-333333333333",
            spanId: "0123456789abcdef",
            name: "chat.request",
            startedAt: "2026-06-17T12:00:00.000Z",
            status: "ok",
            attributes: REQUEST_ATTRIBUTES,
          },
        ],
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockResolveGatewayTenantId).toHaveBeenCalledTimes(1)
    const [rows] = mockInsert.mock.calls[0] as unknown as [Array<{ tenantId: string }>]
    expect(rows.map((row) => row.tenantId)).toEqual([DEPLOYMENT_TENANT])
  })

  const keyedSpan = (name: string) => ({
    spans: [
      {
        traceId: "trace-keyed",
        spanId: "span-keyed",
        name,
        startedAt: "2026-11-16T09:30:00Z",
        status: "ok",
        attributes: REQUEST_ATTRIBUTES,
      },
    ],
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/trace-spans",
    (key) => POST({ request: makeRequest(keyedSpan("first"), key) } as never),
    (key) => POST({ request: makeRequest(keyedSpan("second"), key) } as never),
  )
})
