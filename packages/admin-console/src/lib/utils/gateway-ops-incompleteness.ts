import { GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES } from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"

export const GATEWAY_OPS_CURRENT_LOGGED_SURFACE_IDS = GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES

export const GATEWAY_OPS_CURRENT_LOGGED_SURFACES = [
  "gateway_chat: POST /v1/chat/completions openai stream:false",
  "gateway_chat_stream: POST /v1/chat/completions openai stream:true",
  "gateway_responses: POST /v1/responses non-stream",
  "gateway_responses_stream: POST /v1/responses stream:true",
  "gateway_embeddings: POST /v1/embeddings non-stream",
  "gateway_native_chat: POST /api/v1/sessions/{sessionId}/turns native client wire",
  "gateway_native_retry: POST /api/v1/sessions/{sessionId}/messages/{messageId}/retries native",
  "gateway_native_edit: POST /api/v1/sessions/{sessionId}/messages/{messageId}/edits native",
  "gateway_session_summarize: POST /api/v1/sessions/{sessionId}/summaries summary call and refusals",
] as const

export const GATEWAY_OPS_OPEN_COVERAGE_GAPS = [
  {
    id: "provider_wide_middleware",
    label: "Provider-wide middleware logging",
    detail:
      "Shared CE-safe provider request-log helper is hardened for allowlisted surfaces (buffered/stream/embeddings enqueue use it); global/provider-wide middleware enablement is not available (no automatic interception of unsupported or streaming routes).",
  },
  {
    id: "durable_usage_rollup_cost",
    label: "Usage-rollup estimated cost completeness",
    detail:
      "gateway_usage_rollup foundation exists for tenant + integration-key + period. Budget enforcement uses its own reservation ledger, not the rollup. Estimated cost remains omitted on the request-log-safe write path, so rollup cost completeness stays open.",
  },
  {
    id: "broader_request_logging",
    label: "Broader request logging",
    detail: "Only nine CE-safe surfaces are logged — not complete Gateway request coverage.",
  },
  {
    id: "metrics_runtime",
    label: "Durable metrics runtime",
    detail:
      "Durable (non-request-log) metrics runtime is not available. CE presents safe aggregate metrics status from retention-capped request-log summaries only — not a durable metrics product or Prometheus series.",
  },
] as const

export const GATEWAY_OPS_MCP_ALLOWLIST_STATUS = {
  narrowRuntimeEnforcement: true as const,
  narrowSurfaceHardened: true as const,
  surfaces: [
    "POST /v1/chat/completions openai stream:false",
    "POST /v1/chat/completions openai stream:true",
    "POST /v1/responses non-stream and stream",
  ] as const,
  governanceModeEnv: "GATEWAY_MCP_GOVERNANCE" as const,
  defaultGovernanceMode: "enforce" as const,
  offPostureAvailable: false as const,
  observeModeRequiresExpiry: true as const,
  broaderMcpGovernancePartial: true as const,
  broaderSurfacesOpen: false as const,
  adminPolicyEditorOpen: false as const,
  adminPolicyEditorLanded: true as const,
  adminPolicyEditorSafeToolNamesOnly: true as const,
  connectorCredentialsOpen: true as const,
  toolSandboxingOpen: true as const,
  providerWideMiddlewareOpen: true as const,
  rawToolLogsUnavailable: true as const,
  detail:
    "MCP/tool allowlist enforcement is always on for integration-key requests on chat completions (stream and non-stream) and Responses (stream and non-stream), hardened with a fail-closed store/bridge, tenant/key isolation and safe denial metadata. There is no off switch: GATEWAY_MCP_GOVERNANCE defaults to enforce, and observe mode requires an expiry the Gateway refuses to start past. Admin allowlist editor landed on MCP Servers (safe capability names only). Provider-wide middleware and raw tool logs are not available." as const,
} as const

export const GATEWAY_OPS_EXACT_CACHE_STATUS = {
  helperFoundationExists: true as const,
  helperHardened: true as const,
  safeValueDesignLanded: true as const,
  storageImplemented: false as const,
  runtimeWired: false as const,
  featureFlag: "GATEWAY_EXACT_CACHE_ENABLED" as const,
  featureFlagDefaultOff: true as const,
  intendedSurfaceIfUnblocked: "POST /v1/chat/completions openai stream:false" as const,
  semanticCacheOpen: true as const,
  streamingCacheOpen: true as const,
  toolCacheOpen: true as const,
  multimodalCacheOpen: true as const,
  hitMissMetricsUnavailable: true as const,
  cacheEditorPurgeUnavailable: true as const,
  rawCachedResponsesUnavailable: true as const,
  detail:
    "Response caching is not available. Exact-cache eligibility, tenant/key/provider/model keying and TTL limits are defined, but response-body storage and runtime cache hits/writes are not enabled because they would persist provider completions. Semantic, streaming, tool and multimodal caching, hit/miss metrics and purge controls are not available." as const,
} as const

export const GATEWAY_OPS_CE_GUARDRAIL_STATUS = {
  helperFoundationExists: true as const,
  helperHardened: true as const,
  narrowRuntimeEnforcement: true as const,
  surface: "POST /v1/chat/completions openai stream:false" as const,
  featureFlag: "GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED" as const,
  featureFlagDefaultOff: true as const,
  enterpriseDlpSeparate: true as const,
  fullCeScannerOpen: true as const,
  adminPolicyControlsOpen: true as const,
  adminPolicyControlsDecision: "option_a_read_only_env" as const,
  adminPolicyControlsLanded: false as const,
  responseStreamToolScanningOpen: true as const,
  providerWideMiddlewareOpen: true as const,
  rawMatchedSecretsUnavailable: true as const,
  detail:
    "CE guardrail essentials helper + default-off one-surface runtime deny-before-provider exist for OpenAI chat stream:false when GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED is on (high-confidence secret-like text + unsupported high-risk shapes). Admin guardrail controls are read-only (environment-configured). DLP, Advisor and attachment scanning are Enterprise capabilities. Response, stream and tool scanning and provider-wide middleware are not available." as const,
} as const

export const GATEWAY_OPS_FAILOVER_STATUS = {
  runtimeWired: true as const,
  surfaces: ["POST /v1/chat/completions openai stream:false", "POST /v1/responses non-stream"] as const,
  proofGateComplete: true as const,
  aggregateFailoverUsedCountAvailable: true as const,
  aggregateFailoverUsedCountFromSafeMetadataOnly: true as const,
  seededScenarioOpsCountMatchComplete: true as const,
  streamingFailoverOpen: true as const,
  embeddingsFailoverOpen: true as const,
  adminFailoverEditorOpen: true as const,
  adminFailoverDecision: "option_a_read_only_env" as const,
  adminFailoverEditorLanded: false as const,
  adaptiveLoadBalanceOpen: true as const,
  detail:
    "Bounded failover is live for chat OpenAI stream:false and responses non-stream (env-configured). Safe aggregate failoverUsedCount derives from request-log failover_used=true metadata only (tenant-scoped; logged surfaces only; not provider-wide). Admin failover controls are read-only (environment-configured). Streaming and embeddings failover and adaptive load balancing are not available." as const,
} as const

export type GatewayOpsDeclaredSurfaceCoverageStatus =
  | "covered"
  | "partial"
  | "unsupported"
  | "future"
  | "default-off"
  | "helper-only"
  | "not_applicable"

export const GATEWAY_OPS_DECLARED_SURFACE_COVERAGE_MATRIX = [
  {
    id: "chat_nonstream",
    label: "Chat non-stream",
    requestLog: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    budgetRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    mcpRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    ceGuardrailRuntime: "default-off" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    failoverRuntime: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    exactCacheRuntime: "helper-only" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    usageRollup: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
  },
  {
    id: "chat_stream",
    label: "Chat stream",
    requestLog: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    budgetRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    mcpRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    ceGuardrailRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    failoverRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    exactCacheRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    usageRollup: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
  },
  {
    id: "responses_nonstream",
    label: "Responses non-stream",
    requestLog: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    budgetRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    mcpRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    ceGuardrailRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    failoverRuntime: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    exactCacheRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    usageRollup: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
  },
  {
    id: "responses_stream",
    label: "Responses stream",
    requestLog: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    budgetRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    mcpRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    ceGuardrailRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    failoverRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    exactCacheRuntime: "not_applicable" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    usageRollup: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
  },
  {
    id: "embeddings",
    label: "Embeddings",
    requestLog: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    budgetRuntime: "covered" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    mcpRuntime: "not_applicable" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    ceGuardrailRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    failoverRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    exactCacheRuntime: "unsupported" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
    usageRollup: "partial" as const satisfies GatewayOpsDeclaredSurfaceCoverageStatus,
  },
] as const

export const GATEWAY_OPS_COVERAGE_HONESTY = {
  unknownTreatedAsCovered: false as const,
  catalogueEqualsRuntimeSupport: false as const,
  matrix: GATEWAY_OPS_DECLARED_SURFACE_COVERAGE_MATRIX,
  detail:
    "The declared-surface coverage matrix distinguishes covered / partial / unsupported / future / default-off / helper-only / not_applicable. Unknown capability is never treated as covered. Catalogue availability is not runtime support." as const,
} as const

export type GatewayOpsCapabilityPosture =
  | "live"
  | "partial"
  | "default-off"
  | "helper-only"
  | "hard-stopped"
  | "unavailable_in_ce"
  | "future"

export const GATEWAY_OPS_CAPABILITY_STATUS_INVENTORY = [
  {
    id: "request_log_coverage",
    label: "Request-log coverage",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Live for nine CE-safe surfaces (chat non-stream, chat stream, responses non-stream, responses stream, embeddings, native chat, native retry, native edit, and session summarise). Other Gateway requests are not logged.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "gateway_ops_dashboard",
    label: "Gateway Ops dashboard",
    posture: "live" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Retention-limited aggregate view of gateway request activity and capability status. Aggregates only; raw request logs are not shown.",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "aggregate_metrics_status",
    label: "Aggregate metrics status",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Safe metrics-status presentation from request-log aggregates is live. Durable (non-request-log) metrics runtime is not available.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "usage_rollup",
    label: "Usage rollup",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "gateway_usage_rollup foundation exists (tenant + key + period). Estimated cost is not yet complete. Raw usage rows are not exposed.",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "budget_reservation",
    label: "Gateway budget runtime",
    posture: "live" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Integration-key requests reserve budget before provider dispatch on chat completions (stream and non-stream), Responses and embeddings, and settle against reported usage. Request-count, token and estimated-cost hard limits apply per day or month at tenant and integration-key scope, managed on Usage & Limits. Token and cost limits deny when no bounded estimate exists. Billing is not available.",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "mcp_allowlist",
    label: "MCP allowlist runtime",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Always-on MCP/tool allowlist enforcement for integration-key requests on chat completions (stream and non-stream) and Responses. No off switch; observe mode requires an expiry. The allowlist is managed on MCP Servers (safe capability names).",
    companionHref: "/mcp-servers" as string | null,
    companionLabel: "MCP Servers" as string | null,
  },
  {
    id: "ce_guardrails",
    label: "CE guardrail essentials runtime",
    posture: "default-off" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Off by default. When GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED is on, requests on OpenAI chat stream:false are checked before provider dispatch. Admin controls are read-only (environment-configured). DLP, Advisor and attachment scanning are Enterprise capabilities.",
    companionHref: "/integration-access-keys" as string | null,
    companionLabel: "Integration Keys" as string | null,
  },
  {
    id: "failover",
    label: "Provider failover",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Live for chat OpenAI stream:false and responses non-stream. Safe failoverUsedCount comes from failover_used=true metadata only. Streaming and embeddings failover are not available. Admin failover controls are read-only (environment-configured).",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "capability_runtime_gates",
    label: "Capability runtime gates",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Capability-aware deny-before-provider for chat nonstream/stream, responses nonstream, and embeddings. Failover candidates must be capability-compatible. Unknown capability remains unsupported. Catalogue availability is not runtime support.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "usage_token_fields",
    label: "Usage token-field classification",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Explicit provider token fields are recorded in request-log rows for the logged surfaces; missing/unknown stay null. Estimated cost remains omitted on the safe request-log write path. Token and cost hard limits are enforced by the budget reservation runtime, not from request-log rows.",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "exact_cache",
    label: "Exact response cache",
    posture: "helper-only" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Response caching is not enabled: response-body storage and runtime cache hits/writes are off. Semantic, streaming and tool caching are not available.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "token_cost_budgets",
    label: "Token / cost budget runtime",
    posture: "live" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Token and estimated-cost hard limits reserve a bounded estimate before dispatch and settle against reported usage. Requests with no bounded estimate are denied, and cost uses conservative configured pricing. Request-log rows still omit estimated cost.",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "semantic_cache",
    label: "Semantic cache",
    posture: "future" as const satisfies GatewayOpsCapabilityPosture,
    detail: "Semantic cache is not available.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "raw_logs",
    label: "Raw logs / request drilldown",
    posture: "hard-stopped" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Unavailable on Gateway Ops — aggregates only. Safe metadata-only request detail remains design-only (no runtime). No prompt/body/completion/tool/vector/replay.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "siem_export",
    label: "SIEM / export",
    posture: "unavailable_in_ce" as const satisfies GatewayOpsCapabilityPosture,
    detail: "Out of CE scope — Enterprise observability / SIEM / long-retention packs only.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "alerts_thresholds",
    label: "Alerts / thresholds",
    posture: "future" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "CE Gateway Ops shows display-only status summaries from request-log aggregates. Threshold runtime, external notifications, and SIEM-backed alerts remain future / Enterprise-gated — not on this page.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "responses_streaming_logging",
    label: "Responses streaming request-log",
    posture: "live" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "POST /v1/responses stream:true is logged under its own gateway_responses_stream surface, separate from streaming chat (gateway_chat_stream).",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "provider_wide_middleware",
    label: "Provider-wide middleware logging",
    posture: "future" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "A shared CE-safe helper logs the allowlisted surfaces. Global provider-wide middleware logging is not available.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "admin_editors",
    label: "Admin governance editors",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Budget editor for request-count, token and estimated-cost limits (Usage & Limits) and MCP allowlist editor (MCP Servers). Cache purge is not available; CE guardrail and failover settings are read-only (environment-configured).",
    companionHref: "/usage" as string | null,
    companionLabel: "Usage & Limits" as string | null,
  },
  {
    id: "local_proof_harness",
    label: "Local performance testing",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Performance has been tested locally only, with fake providers; production load characteristics are not yet published.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
  {
    id: "provider_capability_contract",
    label: "Provider / model capability contract",
    posture: "partial" as const satisfies GatewayOpsCapabilityPosture,
    detail:
      "Catalogue availability (models.dev + custom models) is not the same as runtime support. Capability runtime gates deny unsupported paths before provider calls. Unknown capability is not treated as supported. Provider-native and custom_http expansion are not available.",
    companionHref: null as string | null,
    companionLabel: null as string | null,
  },
] as const

export const GATEWAY_OPS_PROVIDER_CAPABILITY_STATUS = {
  contractExists: true as const,
  catalogueAvailable: true as const,
  runtimeSupportEqualsCatalogue: false as const,
  unknownTreatedAsSupported: false as const,
  runtimeGatesLanded: true as const,
  modelsDevBaseCatalogue: true as const,
  customModelsWhereConfigured: true as const,
  exactCacheRuntimeEnabled: false as const,
  providerNativeExpansionDeferred: true as const,
  customHttpUnsupported: true as const,
  detail:
    "Provider/model capability contract distinguishes models.dev/custom catalogue availability from Gateway runtime support. Capability runtime gates deny unsupported paths before provider calls. Unknown capability is not treated as supported. Exact-cache runtime, provider-native expansion and custom_http are not available." as const,
} as const

export const GATEWAY_OPS_SURFACE_OWNERSHIP = {
  gatewayOps: "Gateway capability/status/aggregate metadata from retention-capped request logs" as const,
  usageAndLimits:
    "Usage display plus Gateway budget Admin editor (request-count, token and estimated-cost limits)" as const,
  auditTrail: "Admin/operator action audit — not raw Gateway requests" as const,
  serviceLogs:
    "System/service events — not raw prompts/completions (Enterprise observability layout when licensed)" as const,
  explore: "Safe Enterprise exploration only — no CE raw Gateway request replay" as const,
  alerts: "Enterprise alert rules/SIEM export when licensed — CE Ops is display-only aggregate status" as const,
  dashboard: "Fleet/admin overview — does not replace Gateway Ops aggregates" as const,
  detail:
    "CE Gateway Ops owns safe Gateway aggregate metadata. Usage & Limits owns usage/budget display. Audit Trail owns admin actions. Service Logs / Explore / Alerts under /observability are Enterprise-gated (siemExport) and must not be treated as CE raw Gateway request logs." as const,
} as const

export const GATEWAY_OPS_ALERTS_THRESHOLD_STATUS = {
  displayOnlyStatusSummaries: true as const,
  thresholdRuntimeLanded: false as const,
  externalNotificationsInCe: false as const,
  siemExportInCe: false as const,
  durableMetricsRequired: true as const,
  posture: "display_only_future_enterprise" as const,
  detail:
    "CE presents display-only aggregate status on Gateway Ops. Threshold runtime and external notifications are not available; SIEM/export alerts are Enterprise capabilities." as const,
} as const

export const GATEWAY_OPS_SAFE_REQUEST_DETAIL_STATUS = {
  designLanded: true as const,
  runtimeLanded: false as const,
  rawLogsUnavailable: true as const,
  replayUnavailable: true as const,
  detail:
    "Metadata-only request detail is not available. Raw logs, bodies, completions, tools, vectors and replay are not available in CE." as const,
} as const

export const GATEWAY_OPS_DURABLE_METRICS_DECISION = {
  option: "A" as const,
  durableMetricsRuntimeLanded: false as const,
  aggregateMetricsStatusFromRequestLog: true as const,
  detail:
    "Durable metrics runtime is not available; Gateway Ops shows metrics status from request-log aggregates." as const,
} as const

export const GATEWAY_OPS_PROVIDER_WIDE_MIDDLEWARE_DECISION = {
  option: "B" as const,
  designLanded: true as const,
  runtimeLanded: false as const,
  detail:
    "Provider-wide middleware runtime is not available; logging uses the route-local allowlisted helper." as const,
} as const

export const GATEWAY_OPS_PROOF_HARNESS_STATUS = {
  localHarnessExists: true as const,
  fakeProviderOrHelperOnly: true as const,
  boundedLocalV1SoakExists: true as const,
  productionSoak: false as const,
  realProviderCalls: false as const,
  customerTenantData: false as const,
  performanceParityClaimed: false as const,
  fullGatewayV1Claimed: false as const,
  detail:
    "Performance has been tested locally only, with fake providers and a bounded local soak; production load characteristics are not yet published." as const,
} as const

export const GATEWAY_OPS_BUDGET_HIERARCHY_STATUS = {
  foundationExists: true as const,
  usageSourceFitForRuntime: true as const,
  usageSourceFitForRequestCountRuntime: true as const,
  usageSourceFitForTokenRuntime: false as const,
  usageSourceFitForEstimatedCostRuntime: false as const,
  usageRollupFoundationExists: true as const,
  runtimeEnforcementWired: true as const,
  runtimeRequestCountEnforcementWired: true as const,
  runtimeTokenEnforcementWired: true as const,
  runtimeEstimatedCostEnforcementWired: true as const,
  runtimeSurfaces: [
    "POST /v1/chat/completions openai stream:false",
    "POST /v1/chat/completions openai stream:true",
    "POST /v1/responses non-stream and stream",
    "POST /v1/embeddings",
  ] as const,
  runtimeAlwaysOnForIntegrationKeys: true as const,
  runtimeFailsClosedWhenAdminUnavailable: true as const,
  adminBudgetEditorOpen: false as const,
  adminBudgetEditorLanded: true as const,
  adminBudgetEditorRequestCountOnly: false as const,
  adminBudgetEditorTokenCostBlocked: false as const,
  broaderBudgetGovernancePartial: true as const,
  rawUsageLogsUnavailable: true as const,
  detail:
    "Budget policy foundation exists for tenant and integration-key scopes. Integration-key requests reserve budget before provider dispatch on chat completions (stream and non-stream), Responses and embeddings, then settle against reported usage; the Gateway fails closed when the Admin Console cannot answer. Request-count, token and estimated-cost hard limits apply per day or month. Token and cost limits need a bounded estimate and deny without one; cost uses conservative configured pricing. Admin budget editor on Usage & Limits manages all three limit kinds. Billing and raw usage logs are not available." as const,
} as const

export const GATEWAY_OPS_PROVIDER_WIDE_LOGGING_STATUS = {
  sharedHelperFoundationExists: true as const,
  sharedHelperHardened: true as const,
  globalMiddlewareEnabled: false as const,
  allowlistedSurfacesOnly: true as const,
  embeddingsMigratedToSharedHelper: true as const,
  bufferedAndStreamMigratedToSharedHelper: true as const,
  streamingCoveredByMiddleware: false as const,
  rawPayloadLogging: false as const,
  detail:
    "A hardened shared CE-safe provider request-log helper exists for allowlisted sourceSurface values. Already-covered buffered/stream/embeddings enqueue paths use the shared helper with unchanged row shape, and each row's sourceSurface comes from the request's route and stream mode. Global middleware logging and raw payload logging are not available." as const,
} as const

export const GATEWAY_OPS_USAGE_ROLLUP_STATUS = {
  foundationExists: true as const,
  tableName: "gateway_usage_rollup" as const,
  tenantKeyPeriodScoped: true as const,
  estimatedCostComplete: false as const,
  runtimeBudgetEnforcementWired: true as const,
  runtimeRequestCountBudgetEnforcementWired: true as const,
  runtimeTokenBudgetEnforcementWired: true as const,
  runtimeEstimatedCostBudgetEnforcementWired: true as const,
  runtimeBudgetSourceIsReservationLedger: true as const,
  rawRowsExposedToUi: false as const,
  detail:
    "Narrow tenant + integration-key + period usage-rollup foundation exists (request/token counts with cost-omitted completeness). Runtime budget enforcement for request-count, token and estimated-cost limits reads the budget reservation ledger, not this rollup. Rollup estimated cost is not yet complete. Raw usage rows are not exposed." as const,
} as const

export const GATEWAY_OPS_OUT_OF_CE_SCOPE_GAPS = [
  {
    id: "siem_export_enterprise",
    label: "SIEM / export / Enterprise observability",
    detail: "Out of CE scope — Enterprise-only engines and long-retention packs.",
  },
] as const

export const GATEWAY_OPS_INCOMPLETENESS_METADATA = {
  currentRuntimeSurfacesLogged: 9 as const,
  currentLoggedSurfaceIds: GATEWAY_OPS_CURRENT_LOGGED_SURFACE_IDS,
  currentLoggedSurfaces: GATEWAY_OPS_CURRENT_LOGGED_SURFACES,
  currentLoggedSurface:
    "nine surfaces: gateway_chat, gateway_chat_stream, gateway_responses, gateway_responses_stream, gateway_embeddings, gateway_native_chat, gateway_native_retry, gateway_native_edit, gateway_session_summarize" as const,
  openCoverageGaps: GATEWAY_OPS_OPEN_COVERAGE_GAPS,
  outOfCeScopeGaps: GATEWAY_OPS_OUT_OF_CE_SCOPE_GAPS,
  mcpToolAllowlistStatus: GATEWAY_OPS_MCP_ALLOWLIST_STATUS,
  budgetHierarchyStatus: GATEWAY_OPS_BUDGET_HIERARCHY_STATUS,
  exactCacheStatus: GATEWAY_OPS_EXACT_CACHE_STATUS,
  ceGuardrailStatus: GATEWAY_OPS_CE_GUARDRAIL_STATUS,
  failoverStatus: GATEWAY_OPS_FAILOVER_STATUS,
  capabilityStatusInventory: GATEWAY_OPS_CAPABILITY_STATUS_INVENTORY,
  declaredSurfaceCoverageMatrix: GATEWAY_OPS_DECLARED_SURFACE_COVERAGE_MATRIX,
  coverageHonesty: GATEWAY_OPS_COVERAGE_HONESTY,
  proofHarnessStatus: GATEWAY_OPS_PROOF_HARNESS_STATUS,
  providerCapabilityStatus: GATEWAY_OPS_PROVIDER_CAPABILITY_STATUS,
  providerWideLoggingStatus: GATEWAY_OPS_PROVIDER_WIDE_LOGGING_STATUS,
  usageRollupStatus: GATEWAY_OPS_USAGE_ROLLUP_STATUS,
  surfaceOwnership: GATEWAY_OPS_SURFACE_OWNERSHIP,
  alertsThresholdStatus: GATEWAY_OPS_ALERTS_THRESHOLD_STATUS,
  safeRequestDetailStatus: GATEWAY_OPS_SAFE_REQUEST_DETAIL_STATUS,
  durableMetricsDecision: GATEWAY_OPS_DURABLE_METRICS_DECISION,
  providerWideMiddlewareDecision: GATEWAY_OPS_PROVIDER_WIDE_MIDDLEWARE_DECISION,
  streamTrueLogged: true as const,
  responsesLogged: true as const,
  responsesStreamingLogged: true as const,
  embeddingsLogged: true as const,
  broadMiddlewareLogged: false as const,
  providerWideLoggingLogged: false as const,
  metricsRuntimeImplemented: false as const,
  aggregateMetricsStatusPresentationImplemented: true as const,
  siemExportImplemented: false as const,
  enterpriseObservabilityImplemented: false as const,
  rawLogsAvailable: false as const,
  coverageStatus: "partial" as const,
} as const

export type GatewayOpsIncompletenessMetadata = typeof GATEWAY_OPS_INCOMPLETENESS_METADATA
