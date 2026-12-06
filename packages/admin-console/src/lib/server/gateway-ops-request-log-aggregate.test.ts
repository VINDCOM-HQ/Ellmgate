import { describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  GATEWAY_OPS_INTERNAL_WRITE_ROUTE,
  GATEWAY_OPS_REQUEST_LOG_COMPLETENESS_FLAGS,
  GATEWAY_OPS_REQUEST_LOG_AGGREGATE_ROUTE,
  loadGatewayOpsRequestLogAggregate,
  parseGatewayOpsAggregateQuery,
} from "./gateway-ops-request-log-aggregate"
import { presentCount, zeroCount } from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../../..")
const facadeSrc = readFileSync(
  join(repoRoot, "packages/admin-console/src/lib/server/gateway-ops-request-log-aggregate.ts"),
  "utf8",
)
const routeSrc = readFileSync(
  join(repoRoot, "packages/admin-console/src/routes/api/v1/gateway-ops/request-log-summary/+server.ts"),
  "utf8",
)

const TENANT = "11111111-1111-4111-8111-111111111111"

function summary(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    from: "2026-07-20T00:00:00.000Z",
    to: "2026-07-26T23:59:59.999Z",
    effectiveFrom: "2026-07-20T00:00:00.000Z",
    effectiveTo: "2026-07-26T23:59:59.999Z",
    ceMaxRetentionMs: 30 * 24 * 60 * 60 * 1000,
    retentionWindowClamped: false,
    requests: presentCount(2),
    successfulRequests: presentCount(1),
    failedRequests: presentCount(1),
    deniedRequests: zeroCount(),
    unknownOutcomeRequests: zeroCount(),
    inputTokens: presentCount(10),
    outputTokens: presentCount(20),
    totalTokens: presentCount(30),
    estimatedCostMicroCents: { presence: "unavailable" as const },
    errorCount: presentCount(1),
    latencyMsAverage: presentCount(40),
    latencyMsP50: presentCount(40),
    latencyMsP95: presentCount(40),
    latencySupportedApproximation: true as const,
    providerBreakdown: [{ key: "openai", count: 2 }],
    modelBreakdown: [{ key: "gpt-test", count: 2 }],
    outcomeBreakdown: [
      { key: "ok", count: 1 },
      { key: "provider_error", count: 1 },
    ],
    errorClassBreakdown: [
      { key: "none", count: 1 },
      { key: "provider", count: 1 },
    ],
    integrationKeyFingerprintBreakdown: [{ key: "fp_abc", count: 2 }],
    cacheHitCount: zeroCount(),
    failoverUsedCount: zeroCount(),
    redactedCount: zeroCount(),
    unknownCount: zeroCount(),
    unavailableCount: zeroCount(),
    omittedCount: zeroCount(),
    completenessFlags: ["aggregate_only", "tenant_scoped", "no_body_reconstruction", "ce_retention_capped"],
    bodyPresent: false as const,
    crossTenantAggregate: false as const,
    replacesUsageDashboard: false as const,
    deepLinkUsagePath: "/usage" as const,
    siemExportAllowed: false as const,
    longRetentionAllowed: false as const,
    ...overrides,
  }
}

describe("gateway ops request-log aggregate facade", () => {
  it("exposes the designed Admin session route path and keeps internal write separate", () => {
    expect(GATEWAY_OPS_REQUEST_LOG_AGGREGATE_ROUTE).toBe("/api/v1/gateway-ops/request-log-summary")
    expect(GATEWAY_OPS_INTERNAL_WRITE_ROUTE).toBe("/internal/v1/gateway/request-logs")
    expect(facadeSrc).toContain("readGatewayRequestLogAggregate")
    expect(facadeSrc).not.toContain("requireGatewayService")
    expect(routeSrc).toContain("requireAnyPermission")
    expect(routeSrc).toContain("loadGatewayOpsRequestLogAggregate")
    expect(routeSrc).not.toContain("requireGatewayService")
  })

  it("rejects browser-supplied tenant and forbidden query modes", () => {
    expect(() =>
      parseGatewayOpsAggregateQuery(new URL("http://localhost/api?tenantId=11111111-1111-4111-8111-111111111111")),
    ).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?sql=select%201"))).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?groupBy=provider"))).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?exportMode=true"))).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?siemMode=true"))).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?edition=enterprise"))).toThrow(ApiError)
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?body=secret"))).toThrow(ApiError)
    expect(() =>
      parseGatewayOpsAggregateQuery(
        new URL("http://localhost/api?integrationKeyFingerprint=igk_AnotherLiveFullIntegrationKeyZZZZ9999"),
      ),
    ).toThrow(ApiError)
    expect(() =>
      parseGatewayOpsAggregateQuery(new URL(`http://localhost/api?integrationKeyFingerprint=${"a".repeat(129)}`)),
    ).toThrow(ApiError)
  })

  it("accepts safe filters and converts date-only bounds", () => {
    const parsed = parseGatewayOpsAggregateQuery(
      new URL(
        "http://localhost/api?from=2026-07-20&to=2026-07-26&provider=openai&outcome=ok&breakdownLimit=5&includeRedactedCounts=true&integrationKeyFingerprint=fp_abc",
      ),
    )
    expect(parsed.provider).toBe("openai")
    expect(parsed.outcome).toBe("ok")
    expect(parsed.breakdownLimit).toBe(5)
    expect(parsed.includeRedactedCounts).toBe(true)
    expect(parsed.integrationKeyFingerprint).toBe("fp_abc")
    expect(parsed.from).toBe("2026-07-20")
    expect(parsed.to).toBe("2026-07-26")
  })

  it("rejects unknown enum filters while ignoring non-forbidden unknown keys", () => {
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?outcome=not-a-real-outcome"))).toThrow(
      ApiError,
    )
    expect(() => parseGatewayOpsAggregateQuery(new URL("http://localhost/api?sourceSurface=not_a_surface"))).toThrow(
      ApiError,
    )
    expect(
      parseGatewayOpsAggregateQuery(new URL("http://localhost/api?provider=openai&unknownFutureFilter=1")).provider,
    ).toBe("openai")
  })

  it("loads aggregates with server-derived tenant and discloses three-surface incompleteness", async () => {
    const readAggregate = mock(async (input: unknown) => {
      const record = input as Record<string, unknown>
      expect(record.tenantId).toBe(TENANT)
      expect(record.serverDerivedOnly).toBe(true)
      expect(record.acceptClientTenantUserModelAttrs).toBe(false)
      expect(record.allowCrossTenant).toBe(false)
      expect(record.allowSiemExport).toBe(false)
      expect(record.allowLongRetention).toBe(false)
      expect(record.uiOrApiExposed).toBe(false)
      return {
        status: "ok" as const,
        summary: summary(),
        readHelperImplemented: true as const,
        writeHelperImplemented: true as const,
        gatewayRuntimeWired: false as const,
        requestLogRuntimeImplemented: false as const,
        uiOrApiExposed: false as const,
        failSoft: true as const,
      }
    })

    const result = await loadGatewayOpsRequestLogAggregate(
      { tenantId: TENANT },
      new URL("http://localhost/api/v1/gateway-ops/request-log-summary?from=2026-07-20&to=2026-07-26"),
      { readAggregate },
    )

    expect(readAggregate).toHaveBeenCalledTimes(1)
    expect(result.status).toBe("ok")
    expect(result.deepLinkUsagePath).toBe("/usage")
    expect(result.replacesUsageDashboard).toBe(false)
    expect(result.aggregateApiImplemented).toBe(true)
    expect(result.dashboardUiImplemented).toBe(false)
    expect(result.internalWriteRouteUsed).toBe(false)
    expect(result.internalWriteRoutePath).toBe(GATEWAY_OPS_INTERNAL_WRITE_ROUTE)
    expect(result.incompleteness.currentRuntimeSurfacesLogged).toBe(9)
    expect(result.incompleteness.currentLoggedSurfaces).toEqual([
      "gateway_chat: POST /v1/chat/completions openai stream:false",
      "gateway_chat_stream: POST /v1/chat/completions openai stream:true",
      "gateway_responses: POST /v1/responses non-stream",
      "gateway_responses_stream: POST /v1/responses stream:true",
      "gateway_embeddings: POST /v1/embeddings non-stream",
      "gateway_native_chat: POST /api/v1/sessions/{sessionId}/turns native client wire",
      "gateway_native_retry: POST /api/v1/sessions/{sessionId}/messages/{messageId}/retries native",
      "gateway_native_edit: POST /api/v1/sessions/{sessionId}/messages/{messageId}/edits native",
      "gateway_session_summarize: POST /api/v1/sessions/{sessionId}/summaries summary call and refusals",
    ])
    expect(result.incompleteness.streamTrueLogged).toBe(true)
    expect(result.incompleteness.responsesLogged).toBe(true)
    expect(result.incompleteness.responsesStreamingLogged).toBe(true)
    expect(result.incompleteness.embeddingsLogged).toBe(true)
    expect(result.incompleteness.broadMiddlewareLogged).toBe(false)
    expect(result.incompleteness.providerWideLoggingLogged).toBe(false)
    expect(result.incompleteness.metricsRuntimeImplemented).toBe(false)
    expect(result.incompleteness.siemExportImplemented).toBe(false)
    expect(result.incompleteness.enterpriseObservabilityImplemented).toBe(false)
    expect(result.incompleteness.coverageStatus).toBe("partial")
    for (const flag of GATEWAY_OPS_REQUEST_LOG_COMPLETENESS_FLAGS) {
      expect(result.summary?.completenessFlags).toContain(flag)
    }
    expect(result.summary?.completenessFlags).not.toContain("openai_chat_nonstream_only")
    expect(result.summary?.completenessFlags).not.toContain("responses_not_logged")
    expect(result.summary?.completenessFlags).not.toContain("embeddings_not_logged")
    expect(result.summary?.completenessFlags).not.toContain("responses_streaming_not_logged")
    expect(result.summary?.completenessFlags).not.toContain("four_request_log_surfaces_logged")
    expect(result.summary?.completenessFlags).toContain("gateway_responses_stream_logged")
    const serialized = JSON.stringify(result)
    expect(serialized).not.toMatch(/"prompt"\s*:/)
    expect(serialized).not.toMatch(/"completion"\s*:/)
    expect(serialized).not.toContain("igk_")
    expect(serialized).not.toContain("sk-")
    expect(serialized).not.toContain('"Authorization"')
    expect(serialized).not.toContain('"Cookie"')
    expect(result.summary).not.toHaveProperty("prompt")
    expect(result.summary).not.toHaveProperty("completion")
    expect(result.summary).not.toHaveProperty("body")
    expect(result.summary).not.toHaveProperty("payload")
    expect(result.summary).not.toHaveProperty("metadata")
    expect(result.summary?.bodyPresent).toBe(false)
  })

  it("maps helper soft statuses and keeps fail-soft unavailable", async () => {
    const unavailable = await loadGatewayOpsRequestLogAggregate(
      { tenantId: TENANT },
      new URL("http://localhost/api/v1/gateway-ops/request-log-summary"),
      {
        readAggregate: async () => ({
          status: "skipped_disabled_or_unavailable",
          reasonCode: "read_helper_disabled",
          readHelperImplemented: true,
          writeHelperImplemented: true,
          gatewayRuntimeWired: false,
          requestLogRuntimeImplemented: false,
          uiOrApiExposed: false,
          failSoft: true,
        }),
      },
    )
    expect(unavailable.status).toBe("unavailable")
    expect(unavailable.failSoft).toBe(true)

    const failed = await loadGatewayOpsRequestLogAggregate(
      { tenantId: TENANT },
      new URL("http://localhost/api/v1/gateway-ops/request-log-summary"),
      {
        readAggregate: async () => ({
          status: "failed_soft",
          reasonCode: "aggregate_query_failed",
          readHelperImplemented: true,
          writeHelperImplemented: true,
          gatewayRuntimeWired: false,
          requestLogRuntimeImplemented: false,
          uiOrApiExposed: false,
          failSoft: true,
        }),
      },
    )
    expect(failed.status).toBe("failed_soft")
  })
})

describe("Gateway Ops permission scope", () => {
  it("does not admit department-scoped usage viewers to tenant-wide gateway data", async () => {
    const { GATEWAY_OPS_USAGE_PERMISSIONS } = await import("./gateway-ops-request-log-aggregate")
    expect([...GATEWAY_OPS_USAGE_PERMISSIONS]).toEqual(["view_all_usage", "manage_departments"])
  })
})
