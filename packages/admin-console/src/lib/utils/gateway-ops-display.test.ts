import { describe, expect, it } from "bun:test"
import {
  GATEWAY_OPS_CAPABILITY_PANEL,
  GATEWAY_OPS_CE_COPY,
  GATEWAY_OPS_COVERAGE_PANEL,
  GATEWAY_OPS_CURRENT_LOGGED_SURFACE_IDS,
  GATEWAY_OPS_DANGEROUS_FIXTURE,
  GATEWAY_OPS_FILTERS_DEFERRED,
  GATEWAY_OPS_FILTERS_IMPLEMENTED,
  GATEWAY_OPS_INCOMPLETENESS_COPY,
  GATEWAY_OPS_INCOMPLETENESS_METADATA,
  GATEWAY_OPS_OPEN_COVERAGE_GAPS,
  GATEWAY_OPS_PAGE_ROUTE,
  GATEWAY_OPS_USAGE_DEEP_LINK,
  assertGatewayOpsRenderedTextNoLeak,
  assertGatewayOpsSoftResponseNoHiddenCounts,
  assertGatewayOpsUiPayloadNoLeak,
  buildGatewayOpsSoftResponse,
  formatGatewayOpsPresenceValue,
  gatewayOpsEmptyStateDetail,
  gatewayOpsPresenceKind,
  gatewayOpsReadinessAvailable,
  gatewayOpsSoftStateGuidance,
  gatewayOpsStatusMessage,
  hardenGatewayOpsPageAggregate,
  sanitizeGatewayOpsBreakdownKey,
} from "./gateway-ops-display"

describe("gateway-ops-display hardening", () => {
  it("keeps page route, filters, and usage deep-link constants", () => {
    expect(GATEWAY_OPS_PAGE_ROUTE).toBe("/gateway-ops")
    expect(GATEWAY_OPS_USAGE_DEEP_LINK).toBe("/usage")
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED]).toEqual([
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
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("failoverUsed")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("cacheStatus")
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED, ...GATEWAY_OPS_FILTERS_DEFERRED]).not.toContain("exportMode")
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED, ...GATEWAY_OPS_FILTERS_DEFERRED]).not.toContain("siemMode")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).not.toContain("provider")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).not.toContain("sourceSurface")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.title).toContain("Limited request-log coverage")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("nine surfaces")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("POST /v1/chat/completions")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("stream:false")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("POST /v1/responses")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toMatch(
      /POST \/v1\/responses \(stream:false and stream:true, each recorded as its own surface\)/,
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("POST /v1/embeddings")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).not.toMatch(/only POST \/v1\/chat\/completions/)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).not.toContain("one Gateway surface")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("stream:true")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toContain("chat stream:true")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toMatch(/counted under gateway_chat_stream/)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toMatch(/^Not yet logged[^.]*\/v1\/responses streaming/)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).toContain(
      "/v1/responses streaming is recorded as its own surface and is never counted as streaming chat.",
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toMatch(/\bembeddings\b/)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).toContain("broad Gateway middleware")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).toContain("provider-wide logging")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toContain(
      "Not yet logged: stream:true, /v1/responses, embeddings",
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notFullObservability).toContain("nine Gateway request-log")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notFullObservability).toContain("not full Gateway observability")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notFullObservability).toContain("not complete request logging")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notFullObservability).toContain("not Enterprise observability")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.aggregatesVsRaw).toContain("aggregates only")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.aggregatesVsRaw).toContain("not raw")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.aggregatesVsRaw).toContain("stream chunks")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.aggregatesVsRaw).toContain("embeddings inputs/vectors")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.usageSeparate).toContain("/usage")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.usageSeparate).toContain("does not replace")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.rawLogsUnavailable).toContain("Raw logs are unavailable")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.mcpAllowlistPartial).toContain("always on for integration-key requests")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.mcpAllowlistPartial).toContain("no off switch")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.mcpAllowlistPartial).toContain("managed on MCP Servers")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.mcpAllowlistPartial).not.toContain("GATEWAY_MCP_ALLOWLISTS_ENABLED")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial).toContain(
      "Request-count, token and estimated-cost hard limits are managed on Usage & Limits",
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial).not.toContain("remain blocked")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.ceGuardrailPartial).toContain("read-only (environment-configured)")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.failoverPartial).toContain("read-only (environment-configured)")
    expect(GATEWAY_OPS_CE_COPY.enterpriseOnly).toContain("knowledge wiki")
    expect(GATEWAY_OPS_CE_COPY.companion).toContain("does not replace")
  })

  it("exposes structured coverage panel data for logged surfaces and open gaps", () => {
    expect(GATEWAY_OPS_COVERAGE_PANEL.title).toBe("Coverage status")
    expect([...GATEWAY_OPS_CURRENT_LOGGED_SURFACE_IDS]).toEqual([
      "gateway_chat",
      "gateway_chat_stream",
      "gateway_responses",
      "gateway_responses_stream",
      "gateway_embeddings",
      "gateway_native_chat",
      "gateway_native_retry",
      "gateway_native_edit",
      "gateway_session_summarize",
    ])
    expect(GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaceIds).toEqual(GATEWAY_OPS_CURRENT_LOGGED_SURFACE_IDS)
    expect(GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaces.length).toBe(GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaceIds.length)
    GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaceIds.forEach((id, index) => {
      expect(GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaces[index]?.startsWith(`${id}: `)).toBe(true)
    })
    expect(GATEWAY_OPS_COVERAGE_PANEL.loggedSurfaces).toContain(
      "gateway_responses_stream: POST /v1/responses stream:true",
    )
    expect(GATEWAY_OPS_OPEN_COVERAGE_GAPS.map((gap) => gap.id)).toEqual([
      "provider_wide_middleware",
      "durable_usage_rollup_cost",
      "broader_request_logging",
      "metrics_runtime",
    ])
    expect(JSON.stringify(GATEWAY_OPS_OPEN_COVERAGE_GAPS)).not.toContain("gateway_chat_stream")
    expect(GATEWAY_OPS_OPEN_COVERAGE_GAPS.find((gap) => gap.id === "provider_wide_middleware")?.detail).toMatch(
      /shared CE-safe provider request-log helper is hardened/i,
    )
    expect(GATEWAY_OPS_OPEN_COVERAGE_GAPS.find((gap) => gap.id === "provider_wide_middleware")?.detail).toMatch(
      /global\/provider-wide middleware enablement is not available/i,
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideLoggingStatus.sharedHelperFoundationExists).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideLoggingStatus.sharedHelperHardened).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideLoggingStatus.globalMiddlewareEnabled).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideLoggingStatus.embeddingsMigratedToSharedHelper).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideLoggingLogged).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.usageRollupStatus.foundationExists).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.usageRollupStatus.estimatedCostComplete).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.usageRollupStatus.runtimeRequestCountBudgetEnforcementWired).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.usageRollupFoundationExists).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.usageSourceFitForRuntime).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.runtimeRequestCountEnforcementWired).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.runtimeTokenEnforcementWired).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.runtimeEstimatedCostEnforcementWired).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.runtimeAlwaysOnForIntegrationKeys).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.runtimeFailsClosedWhenAdminUnavailable).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.budgetHierarchyStatus.adminBudgetEditorTokenCostBlocked).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.usageRollupStatus.runtimeBudgetSourceIsReservationLedger).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial).toContain("reserve budget before provider dispatch")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial).not.toContain("GATEWAY_BUDGETS_ENABLED")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial).not.toContain("billing console")
    expect(GATEWAY_OPS_COVERAGE_PANEL.budgetGovernancePartial).toBe(
      GATEWAY_OPS_INCOMPLETENESS_COPY.budgetGovernancePartial,
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.exactCacheStatus.helperHardened).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.exactCacheStatus.storageImplemented).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.exactCacheStatus.runtimeWired).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.exactCachePartial).toContain("Response caching is not available")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.exactCachePartial).toContain("not enabled")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.exactCachePartial).not.toContain("runtime cache enabled")
    expect(GATEWAY_OPS_COVERAGE_PANEL.exactCachePartial).toBe(GATEWAY_OPS_INCOMPLETENESS_COPY.exactCachePartial)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.ceGuardrailStatus.helperHardened).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.ceGuardrailStatus.narrowRuntimeEnforcement).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.ceGuardrailStatus.enterpriseDlpSeparate).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.ceGuardrailPartial).toContain("off by default")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.ceGuardrailPartial).toContain("GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.ceGuardrailPartial).not.toContain("full CE scanner complete")
    expect(GATEWAY_OPS_COVERAGE_PANEL.ceGuardrailPartial).toBe(GATEWAY_OPS_INCOMPLETENESS_COPY.ceGuardrailPartial)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.failoverPartial).toContain("failover_used=true")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.failoverPartial).not.toContain("failover complete")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.failoverPartial).not.toContain("proof gate remains incomplete")
    expect(GATEWAY_OPS_COVERAGE_PANEL.failoverPartial).toBe(GATEWAY_OPS_INCOMPLETENESS_COPY.failoverPartial)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.whatThisDoesNotProve).toContain("SIEM export")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.whatThisDoesNotProve).toContain("raw log access")
    expect(GATEWAY_OPS_CAPABILITY_PANEL.title).toBe("Capability status")
    expect(GATEWAY_OPS_CAPABILITY_PANEL.canonicalOperatorSurface).toBe(true)
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.map((item) => item.id)).toEqual([
      "request_log_coverage",
      "gateway_ops_dashboard",
      "aggregate_metrics_status",
      "usage_rollup",
      "budget_reservation",
      "mcp_allowlist",
      "ce_guardrails",
      "failover",
      "capability_runtime_gates",
      "usage_token_fields",
      "exact_cache",
      "token_cost_budgets",
      "semantic_cache",
      "raw_logs",
      "siem_export",
      "alerts_thresholds",
      "responses_streaming_logging",
      "provider_wide_middleware",
      "admin_editors",
      "local_proof_harness",
      "provider_capability_contract",
    ])
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "exact_cache")?.posture).toBe(
      "helper-only",
    )
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "budget_reservation")?.posture).toBe(
      "live",
    )
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "mcp_allowlist")?.posture).toBe("partial")
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "raw_logs")?.posture).toBe("hard-stopped")
    const responsesStreamingLogging = GATEWAY_OPS_CAPABILITY_PANEL.inventory.find(
      (item) => item.id === "responses_streaming_logging",
    )
    expect(responsesStreamingLogging?.posture).toBe("live")
    expect(responsesStreamingLogging?.detail).toContain("gateway_responses_stream")
    expect(responsesStreamingLogging?.detail).not.toMatch(/recorded under gateway_chat_stream/)
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "token_cost_budgets")?.posture).toBe(
      "live",
    )
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "siem_export")?.posture).toBe(
      "unavailable_in_ce",
    )
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "local_proof_harness")?.posture).toBe(
      "partial",
    )
    expect(
      GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "provider_capability_contract")?.posture,
    ).toBe("partial")
    expect(GATEWAY_OPS_CAPABILITY_PANEL.inventory.find((item) => item.id === "capability_runtime_gates")?.posture).toBe(
      "partial",
    )
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.failoverStatus.proofGateComplete).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.failoverStatus.seededScenarioOpsCountMatchComplete).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.failoverStatus.runtimeWired).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.proofHarnessStatus.localHarnessExists).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.proofHarnessStatus.productionSoak).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.proofHarnessStatus.performanceParityClaimed).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.proofHarnessPartial).toContain("tested locally only")
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerCapabilityStatus.contractExists).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerCapabilityStatus.runtimeSupportEqualsCatalogue).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerCapabilityStatus.unknownTreatedAsSupported).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerCapabilityStatus.runtimeGatesLanded).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.providerCapabilityPartial).toContain("models.dev")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.providerCapabilityPartial).toContain("Capability runtime gates")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.usageTokenFieldsPartial).toContain("the logged surfaces")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.surfaceOwnershipPartial).toContain("Enterprise-gated")
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.exactCacheStatus.safeValueDesignLanded).toBe(true)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.durableMetricsDecision.option).toBe("A")
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.providerWideMiddlewareDecision.option).toBe("B")
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.safeRequestDetailStatus.runtimeLanded).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.alertsThresholdStatus.thresholdRuntimeLanded).toBe(false)
    expect(GATEWAY_OPS_INCOMPLETENESS_METADATA.capabilityStatusInventory.length).toBe(21)
    expect(GATEWAY_OPS_COVERAGE_PANEL.outOfCeScopeGaps[0]?.id).toBe("siem_export_enterprise")
    expect(GATEWAY_OPS_COVERAGE_PANEL.rawLogsUnavailable).toContain("Raw logs are unavailable")
    expect(GATEWAY_OPS_COVERAGE_PANEL.usageSeparate).toContain("/usage")
    expect(GATEWAY_OPS_OPEN_COVERAGE_GAPS.find((gap) => gap.id === "metrics_runtime")?.detail).toMatch(
      /durable \(non-request-log\) metrics runtime is not available/i,
    )
  })

  it("keeps internal planning labels out of operator-facing copy", () => {
    const copy = JSON.stringify([
      GATEWAY_OPS_INCOMPLETENESS_COPY,
      GATEWAY_OPS_COVERAGE_PANEL,
      GATEWAY_OPS_CAPABILITY_PANEL,
      GATEWAY_OPS_INCOMPLETENESS_METADATA,
    ])
    expect(copy).not.toMatch(/\bEpic\b/)
    expect(copy).not.toContain("Track B")
    expect(copy).not.toMatch(/\bGA\b/)
    expect(copy).not.toMatch(/competitiveness/i)
    expect(copy).not.toContain("release-candidate")
    expect(copy).not.toContain("Enterprise Ready")
    expect(copy).not.toMatch(/performance parity/i)
  })

  it("keeps incompleteness banner copy accurate and aligns soft aggregate metadata", () => {
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("nine surfaces")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.covered).toContain("POST /v1/embeddings")
    expect(GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged).not.toMatch(/\bembeddings\b/)
    const soft = buildGatewayOpsSoftResponse("unavailable", "storage_disabled")
    expect(soft.incompleteness.currentRuntimeSurfacesLogged).toBe(9)
    expect(soft.incompleteness.responsesLogged).toBe(true)
    expect(soft.incompleteness.embeddingsLogged).toBe(true)
    expect(soft.incompleteness.streamTrueLogged).toBe(true)
    expect(soft.incompleteness.responsesStreamingLogged).toBe(true)
    expect(soft.incompleteness.broadMiddlewareLogged).toBe(false)
    expect(soft.incompleteness.metricsRuntimeImplemented).toBe(false)
    expect(soft.incompleteness.aggregateMetricsStatusPresentationImplemented).toBe(true)
    expect(soft.incompleteness.rawLogsAvailable).toBe(false)
    expect(soft.incompleteness.coverageStatus).toBe("partial")
    expect(soft.incompleteness.mcpToolAllowlistStatus.narrowRuntimeEnforcement).toBe(true)
    expect(soft.incompleteness.mcpToolAllowlistStatus.narrowSurfaceHardened).toBe(true)
    expect(soft.incompleteness.mcpToolAllowlistStatus.adminPolicyEditorOpen).toBe(false)
    expect(soft.incompleteness.mcpToolAllowlistStatus.adminPolicyEditorLanded).toBe(true)
    expect(soft.incompleteness.mcpToolAllowlistStatus.rawToolLogsUnavailable).toBe(true)
    expect(soft.incompleteness.mcpToolAllowlistStatus.detail).toContain("hardened")
    expect(soft.incompleteness.exactCacheStatus.helperHardened).toBe(true)
    expect(soft.incompleteness.exactCacheStatus.storageImplemented).toBe(false)
    expect(soft.incompleteness.exactCacheStatus.runtimeWired).toBe(false)
    expect(soft.incompleteness.exactCacheStatus.detail).toContain("not enabled")
    expect(soft.incompleteness.ceGuardrailStatus.narrowRuntimeEnforcement).toBe(true)
    expect(soft.incompleteness.ceGuardrailStatus.featureFlagDefaultOff).toBe(true)
    expect(soft.incompleteness.ceGuardrailStatus.enterpriseDlpSeparate).toBe(true)
    expect(soft.incompleteness.ceGuardrailStatus.detail).toContain("default-off")
    expect(soft.deepLinkUsagePath).toBe("/usage")
  })

  it("formats presence values distinctly with kind tags", () => {
    expect(formatGatewayOpsPresenceValue({ presence: "present", value: 12 })).toBe("12")
    expect(formatGatewayOpsPresenceValue({ presence: "zero", value: 0 })).toBe("0")
    expect(formatGatewayOpsPresenceValue({ presence: "unknown" })).toBe("Unknown")
    expect(formatGatewayOpsPresenceValue({ presence: "unavailable" })).toBe("Unavailable")
    expect(formatGatewayOpsPresenceValue({ presence: "redacted" })).toBe("Redacted")
    expect(formatGatewayOpsPresenceValue({ presence: "omitted" })).toBe("Omitted")
    expect(gatewayOpsPresenceKind({ presence: "zero", value: 0 })).toBe("zero")
    expect(gatewayOpsPresenceKind({ presence: "unknown" })).toBe("unknown")
    expect(gatewayOpsPresenceKind({ presence: "unavailable" })).toBe("unavailable")
    expect(gatewayOpsPresenceKind({ presence: "redacted" })).toBe("redacted")
    expect(gatewayOpsPresenceKind({ presence: "omitted" })).toBe("omitted")
    expect(gatewayOpsPresenceKind(undefined)).toBe("unavailable")
    expect(gatewayOpsReadinessAvailable({ presence: "present", value: 1 })).toBe(true)
    expect(gatewayOpsReadinessAvailable({ presence: "zero", value: 0 })).toBe(true)
    expect(gatewayOpsReadinessAvailable({ presence: "unavailable" })).toBe(false)
    expect(gatewayOpsReadinessAvailable(undefined)).toBe(false)
  })

  it("explains soft states with what happened, safe inference, and next action", () => {
    const emptyFiltered = gatewayOpsSoftStateGuidance("empty", true)
    expect(emptyFiltered.whatHappened).toContain("applied filters")
    expect(emptyFiltered.safeToInfer).toContain("empty aggregate")
    expect(emptyFiltered.nextAction).toContain("Clear filters")
    const denied = gatewayOpsSoftStateGuidance("denied_or_invalid_scope", false, "permission_denied")
    expect(denied.whatHappened).toContain("usage-view permission")
    expect(denied.safeToInfer).toContain("intentionally omitted")
    expect(denied.safeToInfer).not.toMatch(/tenantId|userId|igk_|sk-/)
    expect(denied.nextAction).toContain("on one of your roles")
    expect(denied.nextAction).not.toMatch(/IdP|identity provider/i)
    expect(gatewayOpsStatusMessage("denied_or_invalid_scope", "permission_denied")).toContain("permission")
    expect(gatewayOpsEmptyStateDetail("denied_or_invalid_scope", "permission_denied")).toContain("usage-view")
    expect(gatewayOpsEmptyStateDetail("denied_or_invalid_scope", "permission_denied")).not.toMatch(
      /IdP|identity provider/i,
    )
    const invalid = gatewayOpsSoftStateGuidance("denied_or_invalid_scope", true, "invalid_query")
    expect(invalid.whatHappened).toContain("filter")
    expect(invalid.safeToInfer).toContain("filter validation")
    expect(invalid.nextAction).toContain("Clear filters")
    expect(gatewayOpsStatusMessage("denied_or_invalid_scope", "invalid_query")).toContain("filters")
    expect(gatewayOpsStatusMessage("denied_or_invalid_scope", "invalid_query")).not.toContain("permission")
    expect(gatewayOpsEmptyStateDetail("denied_or_invalid_scope", "invalid_query")).toContain("Clear filters")
    expect(gatewayOpsEmptyStateDetail("denied_or_invalid_scope", "invalid_query")).not.toContain("usage-view")
    const failed = gatewayOpsSoftStateGuidance("failed_soft", true)
    expect(failed.nextAction).toContain("Clear filters")
  })

  it("sanitizes breakdown keys and redacts secret-shaped values", () => {
    expect(sanitizeGatewayOpsBreakdownKey("openai")).toBe("openai")
    expect(sanitizeGatewayOpsBreakdownKey(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)).toBe("redacted")
    expect(sanitizeGatewayOpsBreakdownKey(GATEWAY_OPS_DANGEROUS_FIXTURE.providerSecret)).toBe("redacted")
    expect(sanitizeGatewayOpsBreakdownKey(GATEWAY_OPS_DANGEROUS_FIXTURE.authorization)).toBe("redacted")
    const longKey = "m".repeat(200)
    expect(sanitizeGatewayOpsBreakdownKey(longKey).endsWith("…")).toBe(true)
    expect(sanitizeGatewayOpsBreakdownKey(longKey).length).toBeLessThanOrEqual(96)
  })

  it("builds soft responses without hidden counts or forbidden bags", () => {
    for (const status of ["denied_or_invalid_scope", "unavailable", "failed_soft"] as const) {
      const soft = buildGatewayOpsSoftResponse(status, `${status}_reason`)
      expect(soft.summary).toBeUndefined()
      expect(soft.bodyPresent).toBe(false)
      expect(soft.browserClientAttrsTrusted).toBe(false)
      expect(soft.deepLinkUsagePath).toBe("/usage")
      expect(soft.replacesUsageDashboard).toBe(false)
      expect(() => assertGatewayOpsSoftResponseNoHiddenCounts(soft)).not.toThrow()
      expect(() => assertGatewayOpsUiPayloadNoLeak(soft)).not.toThrow()
      expect(gatewayOpsEmptyStateDetail(status).toLowerCase()).toMatch(/aggregate counts|not shown/)
    }
    expect(gatewayOpsStatusMessage("empty")).toContain("No gateway requests")
  })

  it("hardens page aggregates and proves dangerous fixtures are not rendered", () => {
    const denied = hardenGatewayOpsPageAggregate({
      ...buildGatewayOpsSoftResponse("denied_or_invalid_scope", "permission_denied"),
      summary: {
        requests: { presence: "present", value: 99 },
      } as never,
    })
    expect(denied.summary).toBeUndefined()
    expect(() => assertGatewayOpsSoftResponseNoHiddenCounts(denied)).not.toThrow()

    const renderedSafe = [
      formatGatewayOpsPresenceValue({ presence: "zero", value: 0 }),
      formatGatewayOpsPresenceValue({ presence: "unknown" }),
      sanitizeGatewayOpsBreakdownKey("fp_safe_ref"),
      GATEWAY_OPS_INCOMPLETENESS_COPY.notLogged,
      GATEWAY_OPS_COVERAGE_PANEL.rawLogsUnavailable,
      GATEWAY_OPS_USAGE_DEEP_LINK,
    ].join("\n")
    expect(() => assertGatewayOpsRenderedTextNoLeak(renderedSafe)).not.toThrow()
    expect(() =>
      assertGatewayOpsRenderedTextNoLeak(`${renderedSafe}\n${GATEWAY_OPS_DANGEROUS_FIXTURE.prompt}`),
    ).toThrow()
    expect(() => assertGatewayOpsUiPayloadNoLeak(GATEWAY_OPS_DANGEROUS_FIXTURE)).toThrow()
  })
})
