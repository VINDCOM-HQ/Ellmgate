import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isHttpError } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { enterpriseErrorView } from "#lib/enterprise-ui/error-view.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  GATEWAY_OPS_DANGEROUS_FIXTURE,
  assertGatewayOpsRenderedTextNoLeak,
  assertGatewayOpsSoftResponseNoHiddenCounts,
  assertGatewayOpsUiPayloadNoLeak,
} from "#lib/utils/gateway-ops-display.ts"

const routeDir = (import.meta as ImportMeta & { dir: string }).dir
const pageSrc = readFileSync(join(routeDir, "+page.svelte"), "utf8")
const serverSrc = readFileSync(join(routeDir, "+page.server.ts"), "utf8")
const navSrc = readFileSync(join(routeDir, "../../lib/sidebar-nav.ts"), "utf8")
const usagePageExists = (() => {
  try {
    readFileSync(join(routeDir, "../usage/+page.svelte"), "utf8")
    return true
  } catch {
    return false
  }
})()

const mockRequireAnyPermission = mock(async () => ({
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  roles: ["admin"],
}))

const okAggregate = {
  status: "ok" as const,
  summary: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    from: "2026-07-01T00:00:00.000Z",
    to: "2026-07-26T00:00:00.000Z",
    effectiveFrom: "2026-07-01T00:00:00.000Z",
    effectiveTo: "2026-07-26T00:00:00.000Z",
    ceMaxRetentionMs: 2_592_000_000,
    retentionWindowClamped: true,
    requests: { presence: "present" as const, value: 3 },
    successfulRequests: { presence: "present" as const, value: 2 },
    failedRequests: { presence: "present" as const, value: 1 },
    deniedRequests: { presence: "zero" as const, value: 0 },
    unknownOutcomeRequests: { presence: "unknown" as const },
    inputTokens: { presence: "present" as const, value: 10 },
    outputTokens: { presence: "present" as const, value: 20 },
    totalTokens: { presence: "present" as const, value: 30 },
    estimatedCostMicroCents: { presence: "unavailable" as const },
    errorCount: { presence: "present" as const, value: 1 },
    latencyMsAverage: { presence: "omitted" as const },
    latencyMsP50: { presence: "redacted" as const },
    latencyMsP95: { presence: "unavailable" as const },
    latencySupportedApproximation: true as const,
    providerBreakdown: [
      { key: "openai", count: 2 },
      { key: GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey, count: 1 },
    ],
    modelBreakdown: [{ key: "gpt-test", count: 3 }],
    outcomeBreakdown: [{ key: "ok", count: 2 }],
    errorClassBreakdown: [{ key: "rate_limited", count: 1 }],
    integrationKeyFingerprintBreakdown: [{ key: "fp_safe_ref_only", count: 3 }],
    cacheHitCount: { presence: "zero" as const, value: 0 },
    failoverUsedCount: { presence: "zero" as const, value: 0 },
    redactedCount: { presence: "present" as const, value: 1 },
    unknownCount: { presence: "unknown" as const },
    unavailableCount: { presence: "unavailable" as const },
    omittedCount: { presence: "omitted" as const },
    completenessFlags: [
      "nine_request_log_surfaces_logged",
      "gateway_chat_stream_logged",
      "gateway_responses_stream_logged",
    ],
    bodyPresent: false as const,
    crossTenantAggregate: false as const,
    replacesUsageDashboard: false as const,
    deepLinkUsagePath: "/usage" as const,
    siemExportAllowed: false as const,
    longRetentionAllowed: false as const,
  },
  deepLinkUsagePath: "/usage" as const,
  replacesUsageDashboard: false as const,
  bodyPresent: false as const,
  crossTenantAggregate: false as const,
  siemExportAllowed: false as const,
  longRetentionAllowed: false as const,
  aggregateApiImplemented: true as const,
  dashboardUiImplemented: false as const,
  internalWriteRouteUsed: false as const,
  internalWriteRoutePath: "/internal/v1/gateway/request-logs" as const,
  browserClientAttrsTrusted: false as const,
  incompleteness: {
    currentRuntimeSurfacesLogged: 9 as const,
    currentLoggedSurfaces: [
      "gateway_chat: POST /v1/chat/completions openai stream:false",
      "gateway_chat_stream: POST /v1/chat/completions openai stream:true",
      "gateway_responses: POST /v1/responses non-stream",
      "gateway_responses_stream: POST /v1/responses stream:true",
      "gateway_embeddings: POST /v1/embeddings non-stream",
      "gateway_native_chat: POST /api/v1/sessions/{sessionId}/turns native client wire",
      "gateway_native_retry: POST /api/v1/sessions/{sessionId}/messages/{messageId}/retries native",
      "gateway_native_edit: POST /api/v1/sessions/{sessionId}/messages/{messageId}/edits native",
      "gateway_session_summarize: POST /api/v1/sessions/{sessionId}/summaries summary call and refusals",
    ] as const,
    currentLoggedSurface:
      "nine surfaces: gateway_chat, gateway_chat_stream, gateway_responses, gateway_responses_stream, gateway_embeddings, gateway_native_chat, gateway_native_retry, gateway_native_edit, gateway_session_summarize" as const,
    streamTrueLogged: true as const,
    responsesLogged: true as const,
    responsesStreamingLogged: true as const,
    embeddingsLogged: true as const,
    broadMiddlewareLogged: false as const,
    providerWideLoggingLogged: false as const,
    metricsRuntimeImplemented: false as const,
    siemExportImplemented: false as const,
    enterpriseObservabilityImplemented: false as const,
    coverageStatus: "partial" as const,
  },
  readHelperImplemented: true as const,
  failSoft: true as const,
}

const mockLoadAggregate = mock(async () => okAggregate)

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")

class FakeGatewayRequestLogLicenceRequired extends ApiError {
  constructor() {
    super(403, featureAccessMessage("needs_enterprise") ?? "", "license_required")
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

const { load } = await import("./+page.server")

async function refusal(href: string): Promise<unknown> {
  const url = new URL(href)
  return (load as unknown as (event: { request: Request; url: URL }) => Promise<unknown>)({
    request: new Request(url),
    url,
  }).then(
    () => null,
    (error: unknown) => error,
  )
}

describe("gateway-ops page hardening", () => {
  beforeEach(() => {
    editionInstalled = true
    licensed = true
    mockRequireAnyPermission.mockClear()
    mockLoadAggregate.mockClear()
    mockRequireAnyPermission.mockImplementation(async () => ({
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "user-1",
      roles: ["admin"],
    }))
    mockLoadAggregate.mockImplementation(async () => okAggregate)
  })

  it("renders the edition card without the Enterprise package", async () => {
    editionInstalled = false
    const refused = await refusal("http://localhost/gateway-ops")
    expect(isHttpError(refused, 403)).toBe(true)
    if (!isHttpError(refused)) return
    expect(refused.body).toMatchObject({
      code: "license_required",
      requirement: "edition",
      featureLabel: "Gateway Ops",
    })
    expect(enterpriseErrorView(403, refused.body)?.kind).toBe("edition")
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })

  it("renders the licence card without the gateway request log licence", async () => {
    licensed = false
    const refused = await refusal("http://localhost/gateway-ops")
    expect(isHttpError(refused, 403)).toBe(true)
    if (!isHttpError(refused)) return
    expect(refused.body).toMatchObject({
      code: "license_required",
      requirement: "feature",
      access: "needs_enterprise",
      featureLabel: "Gateway Ops",
    })
    expect(enterpriseErrorView(403, refused.body)).toEqual({
      kind: "licence",
      access: "needs_enterprise",
      featureLabel: "Gateway Ops",
    })
    expect(mockLoadAggregate).not.toHaveBeenCalled()
  })

  it("does not render filters or counts while the request log is unlicensed", async () => {
    licensed = false
    const refused = await refusal("http://localhost/gateway-ops?outcome=ok")
    expect(isHttpError(refused, 403)).toBe(true)
    if (!isHttpError(refused)) return
    expect(JSON.stringify(refused.body)).not.toContain("outcome")
  })

  it("loads aggregates via shared facade with server-derived tenant", async () => {
    const result = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops?from=2026-07-01&to=2026-07-26&tenantId=evil"),
    } as never)
    expect(result.pageRoute).toBe("/gateway-ops")
    expect(result.readOnly).toBe(true)
    expect(result.filtersImplemented).toEqual([
      "from",
      "to",
      "sourceSurface",
      "provider",
      "model",
      "outcome",
      "errorClass",
      "integrationKeyFingerprint",
      "includeRedactedCounts",
    ])
    expect(result.filtersDeferred).toContain("failoverUsed")
    expect(result.filtersDeferred).toContain("cacheStatus")
    expect(result.filtersDeferred).not.toContain("provider")
    expect(result.appliedFilters.map((item) => item.key)).toEqual(["from", "to"])
    expect(result.filterOptions.provider).toContain("openai")
    expect(result.filterOptions.provider).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
    expect(result.filterOptions.integrationKeyFingerprint).toEqual(["fp_safe_ref_only"])
    expect(result.filterOptions.integrationKeyFingerprint.every((value) => !/^igk_/.test(value))).toBe(true)
    expect(JSON.stringify(result.filterOptions)).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
    expect(JSON.stringify(result.filterOptions)).not.toMatch(/igk_[A-Za-z0-9]{20,}/)
    expect(result.clearFiltersHref).toBe("/gateway-ops")
    expect(result.aggregate.status).toBe("ok")
    expect(result.aggregate.dashboardUiImplemented).toBe(true)
    expect(result.aggregate.deepLinkUsagePath).toBe("/usage")
    expect(result.aggregate.browserClientAttrsTrusted).toBe(false)
    expect(result.aggregate.replacesUsageDashboard).toBe(false)
    expect(mockLoadAggregate).toHaveBeenCalled()
    const [authCtx, url] = mockLoadAggregate.mock.calls[0] as [{ tenantId: string }, URL]
    expect(authCtx.tenantId).toBe("11111111-1111-4111-8111-111111111111")
    expect(url.searchParams.get("tenantId")).toBe("evil")
  })

  it("forwards safe filter params and builds applied filter chips", async () => {
    const result = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL(
        "http://localhost/gateway-ops?from=2026-07-01&to=2026-07-26&provider=openai&outcome=ok&sourceSurface=gateway_chat",
      ),
    } as never)
    expect(result.hasActiveFilters).toBe(true)
    expect(result.appliedFilters.map((item) => item.key)).toEqual([
      "from",
      "to",
      "sourceSurface",
      "provider",
      "outcome",
    ])
    expect(result.appliedFilters.find((item) => item.key === "provider")?.removeHref).toContain("outcome=ok")
    expect(result.appliedFilters.find((item) => item.key === "provider")?.removeHref).not.toContain("provider=")
    const [, url] = mockLoadAggregate.mock.calls[0] as [{ tenantId: string }, URL]
    expect(url.searchParams.get("provider")).toBe("openai")
    expect(url.searchParams.get("outcome")).toBe("ok")
    expect(url.searchParams.get("sourceSurface")).toBe("gateway_chat")
    expect(url.searchParams.get("tenantId")).toBeNull()
  })

  it("maps unauthenticated and forbidden callers to denied without hidden counts", async () => {
    mockRequireAnyPermission.mockImplementation(async () => {
      throw new ApiError(401, "Unauthorized")
    })
    const unauth = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops"),
    } as never)
    expect(unauth.aggregate.status).toBe("denied_or_invalid_scope")
    expect(unauth.aggregate.summary).toBeUndefined()
    expect(unauth.aggregate.bodyPresent).toBe(false)
    expect(() => assertGatewayOpsSoftResponseNoHiddenCounts(unauth.aggregate)).not.toThrow()
    expect(() => assertGatewayOpsUiPayloadNoLeak(unauth.aggregate)).not.toThrow()

    mockRequireAnyPermission.mockImplementation(async () => {
      throw new ApiError(403, "Insufficient permissions")
    })
    const denied = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops"),
    } as never)
    expect(denied.aggregate.status).toBe("denied_or_invalid_scope")
    expect(denied.aggregate.reasonCode).toBe("permission_denied")
    expect(denied.aggregate.summary).toBeUndefined()
  })

  it("maps invalid date queries and load failures to safe soft states", async () => {
    mockLoadAggregate.mockImplementation(async () => {
      throw new ApiError(400, "Invalid date range")
    })
    const invalid = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops?from=not-a-date"),
    } as never)
    expect(invalid.aggregate.status).toBe("denied_or_invalid_scope")
    expect(invalid.aggregate.reasonCode).toBe("invalid_query")
    expect(invalid.aggregate.summary).toBeUndefined()

    mockLoadAggregate.mockImplementation(async () => {
      throw new Error("boom")
    })
    const failed = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops"),
    } as never)
    expect(failed.aggregate.status).toBe("failed_soft")
    expect(failed.aggregate.summary).toBeUndefined()
  })

  it("drops unsafe fingerprint chips and soft-denies when facade rejects secret-like fingerprint filters", async () => {
    mockLoadAggregate.mockImplementation(async () => {
      throw new ApiError(400, "Invalid request")
    })
    const result = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL(
        `http://localhost/gateway-ops?integrationKeyFingerprint=${GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey}&provider=openai`,
      ),
    } as never)
    expect(result.aggregate.status).toBe("denied_or_invalid_scope")
    expect(result.aggregate.reasonCode).toBe("invalid_query")
    expect(result.aggregate.summary).toBeUndefined()
    expect(result.appliedFilters.map((item) => item.key)).toEqual(["provider"])
    expect(JSON.stringify(result.appliedFilters)).not.toContain("igk_")
    expect(JSON.stringify(result.appliedFilters)).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
    expect(() => assertGatewayOpsSoftResponseNoHiddenCounts(result.aggregate)).not.toThrow()
  })

  it("keeps filtered empty aggregates free of hidden counts and exposes clear-filters action metadata", async () => {
    mockLoadAggregate.mockImplementation(async () => ({
      ...okAggregate,
      status: "empty" as const,
      summary: undefined,
    }))
    const empty = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops?provider=openai&outcome=ok"),
    } as never)
    expect(empty.aggregate.status).toBe("empty")
    expect(empty.aggregate.summary).toBeUndefined()
    expect(empty.hasActiveFilters).toBe(true)
    expect(empty.clearFiltersHref).toBe("/gateway-ops")
    expect(empty.appliedFilters.map((item) => item.key)).toEqual(["provider", "outcome"])
    expect(() => assertGatewayOpsSoftResponseNoHiddenCounts(empty.aggregate)).not.toThrow()
  })

  it("strips summary from unavailable and empty facade responses", async () => {
    mockLoadAggregate.mockImplementation(async () => ({
      ...okAggregate,
      status: "unavailable" as const,
      reasonCode: "storage_disabled",
    }))
    const unavailable = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops"),
    } as never)
    expect(unavailable.aggregate.status).toBe("unavailable")
    expect(unavailable.aggregate.summary).toBeUndefined()

    mockLoadAggregate.mockImplementation(async () => ({
      ...okAggregate,
      status: "empty" as const,
    }))
    const empty = await load({
      request: new Request("http://localhost/gateway-ops"),
      url: new URL("http://localhost/gateway-ops"),
    } as never)
    expect(empty.aggregate.status).toBe("empty")
    expect(empty.aggregate.summary).toBeUndefined()
  })

  it("keeps page source read-only, accessible, incomplete, and no-leak", () => {
    expect(serverSrc).toContain("requireAnyPermission")
    expect(serverSrc).toContain("loadGatewayOpsRequestLogAggregate")
    expect(serverSrc).toContain("hardenGatewayOpsPageAggregate")
    expect(serverSrc).not.toContain("requireGatewayService")
    expect(pageSrc).toContain("Open Usage & Limits")
    expect(pageSrc).toContain("GATEWAY_OPS_USAGE_DEEP_LINK")
    expect(pageSrc).toContain("gateway-ops-incompleteness")
    expect(pageSrc).toContain("GATEWAY_OPS_COVERAGE_PANEL")
    expect(pageSrc).toContain("GATEWAY_OPS_CE_COPY")
    expect(pageSrc).toContain("gateway-ops-logged-surfaces")
    expect(pageSrc).toContain("gateway-ops-open-gaps")
    expect(pageSrc).toContain("gateway-ops-raw-logs-unavailable")
    expect(pageSrc).toContain("gateway-ops-mcp-allowlist-partial")
    expect(pageSrc).toContain("gateway-ops-usage-separate")
    expect(pageSrc).toContain("notFullObservability")
    expect(pageSrc).toContain("usageSeparate")
    expect(pageSrc).toContain("rawLogsUnavailable")
    expect(pageSrc).toContain("mcpAllowlistPartial")
    expect(pageSrc).not.toContain("one Gateway surface")
    expect(pageSrc).not.toContain("covers only POST /v1/chat/completions")
    expect(pageSrc).toContain('aria-label="Gateway Ops filters"')
    expect(pageSrc).toContain('name="sourceSurface"')
    expect(pageSrc).toContain('name="provider"')
    expect(pageSrc).toContain('name="model"')
    expect(pageSrc).toContain('name="outcome"')
    expect(pageSrc).toContain('name="errorClass"')
    expect(pageSrc).toContain('name="integrationKeyFingerprint"')
    expect(pageSrc).toContain('name="includeRedactedCounts"')
    expect(pageSrc).toContain("gateway-ops-filter-chips")
    expect(pageSrc).toContain("gateway-ops-filters-clear")
    expect(pageSrc).toContain("btn-primary")
    expect(pageSrc).toContain("btn-ghost")
    expect(pageSrc).toContain("input-field")
    expect(pageSrc).toContain("<FilterBar")
    expect(pageSrc).toContain("<FilterMenu")
    expect(pageSrc).toContain("alert-warning")
    expect(pageSrc).toContain("alert-error")
    expect(pageSrc).toContain("GATEWAY_OPS_COVERAGE_PANEL.badge")
    expect(pageSrc).toContain("Badge")
    expect(pageSrc).toContain("are not filterable yet")
    expect(pageSrc).toContain("sanitizeGatewayOpsBreakdownKey")
    expect(pageSrc).toContain("gatewayOpsPresenceKind")
    expect(pageSrc).toContain("gatewayOpsEmptyStateDetail")
    expect(pageSrc).toContain("gatewayOpsFilteredEmptyDetail")
    expect(pageSrc).toContain("gatewayOpsSoftStateGuidance")
    expect(pageSrc).toContain("<caption")
    expect(pageSrc).toContain('scope="col"')
    expect(pageSrc).toContain("Provider breakdown")
    expect(pageSrc).toContain("Model breakdown")
    expect(pageSrc).toContain("Outcome breakdown")
    expect(pageSrc).toContain("Error class breakdown")
    expect(pageSrc).toContain("Integration-key fingerprint")
    expect(pageSrc).toContain("gateway-ops-primary-breakdowns")
    expect(pageSrc).toContain("gateway-ops-soft-what")
    expect(pageSrc).toContain("gateway-ops-metrics-status")
    expect(pageSrc).toContain("buildGatewayOpsMetricsStatus")
    expect(pageSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(pageSrc).not.toMatch(/\bprompt\b/)
    expect(pageSrc).not.toMatch(/\bcompletion\b/)
    expect(pageSrc).not.toContain("exportMode")
    expect(pageSrc).not.toContain("siemMode")
    expect(pageSrc).not.toContain("longRetentionMode")
    expect(pageSrc).not.toContain("groupBy")
    expect(pageSrc).not.toContain('name="tenantId"')
    expect(pageSrc).not.toContain('name="failoverUsed"')
    expect(pageSrc).not.toContain('name="cacheStatus"')
    expect(pageSrc).not.toContain("glass-card")
    expect(navSrc).toContain('href: "/gateway-ops"')
    expect(navSrc).toContain('subsection: "usage-fleet"')
    expect(navSrc).toContain("anyOfPermissions")
    expect(navSrc).toContain("view_all_usage")
    expect(pageSrc).toContain("reasonCode")
    expect(pageSrc).toContain("Invalid filters")
    expect(usagePageExists).toBe(true)
    expect(() => assertGatewayOpsRenderedTextNoLeak(pageSrc)).not.toThrow()
    expect(() => assertGatewayOpsRenderedTextNoLeak(`${pageSrc}\n${GATEWAY_OPS_DANGEROUS_FIXTURE.prompt}`)).toThrow()
  })
})
