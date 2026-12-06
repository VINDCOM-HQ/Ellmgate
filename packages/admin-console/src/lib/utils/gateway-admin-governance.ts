export const GATEWAY_ADMIN_GOVERNANCE_COPY = {
  requestCountBudgets:
    "Budgets cover every caller: integration keys, WebUI users and engine users (TUI, Desktop, VS Code), scoped to everyone, a user, a role, a department or an integration key. The Gateway enforces hard limits by reserving budget before provider dispatch on chat completions (stream and non-stream), Responses, native turns and embeddings, then settling against reported usage. Soft limits warn and alert instead of refusing.",
  tokenCostLimits:
    "Token and estimated-cost hard limits are enforced from bounded estimates reserved before dispatch and settled against reported usage. A request with no bounded estimate is denied rather than guessed.",
  mcpAllowlist:
    "MCP/tool allowlist entries store safe capability names only for an integration key. The Gateway always enforces them on chat completions and Responses; there is no off switch. An empty allowlist denies requested tools unless the key is set to allow client-declared tools.",
  ceGuardrailReadOnly:
    "CE guardrail essentials are env-flag only (GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED). Admin policy controls are not editable here. DLP, Advisor and attachment scanning are Enterprise capabilities.",
  failoverReadOnly:
    "Bounded failover is env/config only (GATEWAY_FAILOVER_ENABLED + GATEWAY_FAILOVER_CONFIG_JSON). Admin failover editor is not available. Capability-compatible candidates are required at runtime.",
  modelCapabilityVisibility:
    "Catalogue availability (models.dev + custom models) is not Gateway runtime support. Unknown capability remains unsupported. No unsafe Admin override is available.",
  blockedControls:
    "Exact-cache runtime, semantic cache, durable metrics runtime, provider-wide middleware, raw logs/request replay, and SIEM/export are not available in this edition or are Enterprise capabilities.",
  whatThisDoesNotProve:
    "Admin governance editors do not cover billing, exact-cache, SIEM/export, or Enterprise DLP/advisor/AV.",
} as const

export const GATEWAY_ADMIN_GOVERNANCE_BLOCKED_CONTROLS = [
  { id: "exact_cache", posture: "Not available", label: "Exact-cache runtime" },
  { id: "semantic_cache", posture: "Not available", label: "Semantic cache" },
  { id: "durable_metrics", posture: "Not available", label: "Durable metrics runtime" },
  { id: "provider_wide_middleware", posture: "Not available", label: "Provider-wide middleware runtime" },
  { id: "raw_logs", posture: "Not available", label: "Raw logs / request drilldown / replay" },
  { id: "siem_export", posture: "Enterprise Edition", label: "SIEM / export" },
  { id: "ce_guardrail_admin", posture: "Configured by environment", label: "CE guardrail Admin controls" },
  { id: "failover_admin", posture: "Configured by environment", label: "Failover Admin controls" },
] as const

export const GATEWAY_ADMIN_GOVERNANCE_NO_LEAK_FORBIDDEN = [
  "prompt",
  "completion",
  "requestBody",
  "responseBody",
  "toolArgs",
  "toolResults",
  "embedding",
  "vector",
  "providerRawError",
  "fullIntegrationKey",
  "baseUrlSecret",
] as const

export function assertGatewayAdminGovernancePayloadNoLeak(payload: unknown): void {
  const text = JSON.stringify(payload)
  for (const key of [
    '"prompt"',
    '"completion"',
    '"requestBody"',
    '"responseBody"',
    '"toolArgs"',
    '"toolResults"',
    '"embedding"',
    '"vector"',
    '"authorization"',
    '"igk_',
  ] as const) {
    if (text.includes(key)) {
      throw new Error(`gateway admin governance payload must not include ${key}`)
    }
  }
}
