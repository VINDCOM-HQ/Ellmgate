import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const mockRequireAnyPermission = mock(async () => ({
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  roles: ["admin"],
}))

const mockLoadAggregate = mock(async () => ({
  status: "ok",
  summary: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    deepLinkUsagePath: "/usage",
    replacesUsageDashboard: false,
    bodyPresent: false,
    completenessFlags: ["three_nonstream_surfaces_logged"],
  },
  deepLinkUsagePath: "/usage",
  replacesUsageDashboard: false,
  bodyPresent: false,
  crossTenantAggregate: false,
  siemExportAllowed: false,
  longRetentionAllowed: false,
  aggregateApiImplemented: true,
  dashboardUiImplemented: false,
  internalWriteRouteUsed: false,
  internalWriteRoutePath: "/internal/v1/gateway/request-logs",
  browserClientAttrsTrusted: false,
  incompleteness: {
    currentRuntimeSurfacesLogged: 3,
    currentLoggedSurfaces: [
      "gateway_chat: POST /v1/chat/completions openai stream:false",
      "gateway_responses: POST /v1/responses non-stream",
      "gateway_embeddings: POST /v1/embeddings non-stream",
    ],
    currentLoggedSurface:
      "five surfaces: gateway_chat, gateway_chat_stream, gateway_responses, gateway_responses_stream, gateway_embeddings",
    streamTrueLogged: true,
    responsesLogged: true,
    responsesStreamingLogged: false,
    embeddingsLogged: true,
    broadMiddlewareLogged: false,
    providerWideLoggingLogged: false,
    metricsRuntimeImplemented: false,
    siemExportImplemented: false,
    enterpriseObservabilityImplemented: false,
    coverageStatus: "partial",
  },
  readHelperImplemented: true,
  failSoft: true,
}))

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")

class FakeGatewayRequestLogLicenceRequired extends ApiError {
  constructor() {
    super(403, "This feature requires an Enterprise licence")
  }
}

let editionInstalled = true
let licensed = true

mock.module("#lib/server/gateway-request-log-access.ts", () => ({
  GatewayRequestLogLicenceRequired: FakeGatewayRequestLogLicenceRequired,
  requireGatewayRequestLog: async () => {
    if (!editionInstalled) throw new EnterpriseEditionRequired()
    if (!licensed) throw new FakeGatewayRequestLogLicenceRequired()
    return {}
  },
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: mockRequireAnyPermission,
}))

mock.module("#lib/server/gateway-ops-request-log-aggregate.ts", () => ({
  GATEWAY_OPS_USAGE_PERMISSIONS: ["view_all_usage", "manage_departments"],
  loadGatewayOpsRequestLogAggregate: mockLoadAggregate,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  handleError: (e: unknown) => {
    if (e instanceof ApiError) {
      return houseErrorResponse({
        status: e.status,
        code: e.code,
        message: e.message,
        details: e.details,
        retryAfterSeconds: e.retryAfterSeconds,
      })
    }
    return houseErrorResponse({ status: 500, code: "internal_error", message: "Internal server error" })
  },
}))

const readySummary = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  from: "2026-07-20T00:00:00.000Z",
  to: "2026-07-26T23:59:59.999Z",
  requests: 3,
  ceMaxRetentionMs: 1,
  latencySupportedApproximation: true,
  deepLinkUsagePath: "/usage",
  replacesUsageDashboard: false,
  bodyPresent: false,
  crossTenantAggregate: false,
  siemExportAllowed: false,
  longRetentionAllowed: false,
  completenessFlags: ["nine_request_log_surfaces_logged"],
}

const { GET } = await import("./+server")

function makeRequest(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "GET",
    headers: {
      Cookie: "__session=admin-session",
      ...headers,
    },
  })
}

describe("GET /api/v1/gateway-ops/request-log-summary", () => {
  beforeEach(() => {
    editionInstalled = true
    licensed = true
    mockRequireAnyPermission.mockClear()
    mockRequireAnyPermission.mockImplementation(async () => ({
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "user-1",
      roles: ["admin"],
    }))
    mockLoadAggregate.mockClear()
    mockLoadAggregate.mockImplementation(async () => ({
      status: "ok",
      summary: readySummary,
      deepLinkUsagePath: "/usage",
      replacesUsageDashboard: false,
      bodyPresent: false,
      crossTenantAggregate: false,
      siemExportAllowed: false,
      longRetentionAllowed: false,
      aggregateApiImplemented: true,
      dashboardUiImplemented: false,
      internalWriteRouteUsed: false,
      internalWriteRoutePath: "/internal/v1/gateway/request-logs",
      browserClientAttrsTrusted: false,
      incompleteness: {
        currentRuntimeSurfacesLogged: 3,
        currentLoggedSurfaces: [
          "gateway_chat: POST /v1/chat/completions openai stream:false",
          "gateway_responses: POST /v1/responses non-stream",
          "gateway_embeddings: POST /v1/embeddings non-stream",
        ],
        currentLoggedSurface:
          "five surfaces: gateway_chat, gateway_chat_stream, gateway_responses, gateway_responses_stream, gateway_embeddings",
        streamTrueLogged: true,
        responsesLogged: true,
        responsesStreamingLogged: false,
        embeddingsLogged: true,
        broadMiddlewareLogged: false,
        providerWideLoggingLogged: false,
        metricsRuntimeImplemented: false,
        siemExportImplemented: false,
        enterpriseObservabilityImplemented: false,
        coverageStatus: "partial",
      },
      readHelperImplemented: true,
      failSoft: true,
    }))
  })

  it("requires Admin session permissions before aggregate load", async () => {
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary?from=2026-07-20&to=2026-07-26")
    const res = await GET({
      request: makeRequest(url.toString()),
      url,
    } as never)
    expect(res.status).toBe(200)
    expect(mockRequireAnyPermission).toHaveBeenCalledTimes(1)
    expect(mockLoadAggregate).toHaveBeenCalledTimes(1)
    const body = await res.json()
    expect(Object.keys(body.data).sort()).toEqual(["completenessFlags", "status", "summary"])
    expect(body.data.status).toBe("ok")
    expect(body.data.summary.requests).toBe(3)
    expect(body.data.completenessFlags).toEqual(["nine_request_log_surfaces_logged"])
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(JSON.stringify(body)).not.toContain("igk_")
    expect(JSON.stringify(body)).not.toContain("sk-")
    expect(JSON.stringify(body)).not.toContain("secret prompt")
  })

  it("denies unauthenticated callers", async () => {
    mockRequireAnyPermission.mockImplementation(async () => {
      throw new ApiError(401, "Missing or invalid authentication")
    })
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({
      request: makeRequest(url.toString(), { Cookie: "" }),
      url,
    } as never)
    expect(res.status).toBe(401)
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })

  it("denies callers without usage permissions", async () => {
    mockRequireAnyPermission.mockImplementation(async () => {
      throw new ApiError(403, "Insufficient permissions")
    })
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({
      request: makeRequest(url.toString()),
      url,
    } as never)
    expect(res.status).toBe(403)
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })

  it("passes server-derived tenant and URL into the shared facade", async () => {
    const url = new URL(
      "http://localhost/api/v1/gateway-ops/request-log-summary?from=2026-07-20&to=2026-07-26&provider=openai",
    )
    await GET({
      request: makeRequest(url.toString()),
      url,
    } as never)
    expect(mockLoadAggregate.mock.calls[0]?.[0]).toEqual({
      tenantId: "11111111-1111-4111-8111-111111111111",
    })
    expect(String(mockLoadAggregate.mock.calls[0]?.[1])).toContain("provider=openai")
  })

  it("asks only for tenant-wide usage permissions, never department-scoped usage", async () => {
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    await GET({ request: makeRequest(url.toString()), url } as never)
    const permissions = (mockRequireAnyPermission.mock.calls[0] as unknown[] | undefined)?.[1]
    expect(permissions).toEqual(["view_all_usage", "manage_departments"])
  })

  it("never sends constant implementation flags or the tenant id", async () => {
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const body = await (await GET({ request: makeRequest(url.toString()), url } as never)).json()
    const text = JSON.stringify(body)
    for (const flag of [
      "aggregateApiImplemented",
      "failSoft",
      "internalWriteRoutePath",
      "dashboardUiImplemented",
      "readHelperImplemented",
      "deepLinkUsagePath",
      "reasonCode",
      "tenantId",
    ]) {
      expect(`${flag}:${text.includes(flag)}`).toBe(`${flag}:false`)
    }
  })

  it("surfaces an aggregate query failure as 503 request_log_unavailable with Retry-After", async () => {
    mockLoadAggregate.mockImplementation(
      async () => ({ status: "failed_soft", reasonCode: "aggregate_query_failed" }) as never,
    )
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({ request: makeRequest(url.toString()), url } as never)
    expect(res.status).toBe(503)
    expect(res.headers.get("retry-after")).toBe("30")
    const body = await res.json()
    expect(body.error.code).toBe("request_log_unavailable")
    expect(body.data).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain("aggregate_query_failed")
  })

  it("answers an unavailable request log as 503, not a 2xx", async () => {
    mockLoadAggregate.mockImplementation(
      async () => ({ status: "unavailable", reasonCode: "read_helper_disabled" }) as never,
    )
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({ request: makeRequest(url.toString()), url } as never)
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe("request_log_unavailable")
  })

  it("answers a ready status without a summary as 503", async () => {
    mockLoadAggregate.mockImplementation(async () => ({ status: "ok" }) as never)
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({ request: makeRequest(url.toString()), url } as never)
    expect(res.status).toBe(503)
  })

  it("answers an inverted range as 400 invalid_request with issues", async () => {
    mockLoadAggregate.mockImplementation(
      async () => ({ status: "denied_or_invalid_scope", reasonCode: "from_after_to" }) as never,
    )
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({ request: makeRequest(url.toString()), url } as never)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.code).toBe("invalid_request")
    expect(body.error.details.issues[0].path).toBe("from")
  })

  it("answers any other scope denial as 403 forbidden", async () => {
    mockLoadAggregate.mockImplementation(
      async () => ({ status: "denied_or_invalid_scope", reasonCode: "forbidden_field" }) as never,
    )
    const url = new URL("http://localhost/api/v1/gateway-ops/request-log-summary")
    const res = await GET({ request: makeRequest(url.toString()), url } as never)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe("forbidden")
  })

  it("rejects a cross-site mutation it does not serve: only GET is exported", async () => {
    const routeModule = await import("./+server")
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
  })

  it("returns 403 license_required without the Enterprise package", async () => {
    editionInstalled = false
    const res = await GET({
      request: makeRequest("http://localhost/api/v1/gateway-ops/request-log-summary"),
      url: new URL("http://localhost/api/v1/gateway-ops/request-log-summary"),
    } as never)
    expect(res.status).toBe(403)
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })

  it("returns 403 without the gateway request log licence", async () => {
    licensed = false
    const res = await GET({
      request: makeRequest("http://localhost/api/v1/gateway-ops/request-log-summary"),
      url: new URL("http://localhost/api/v1/gateway-ops/request-log-summary"),
    } as never)
    expect(res.status).toBe(403)
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })
})
