export const MCP_CREDENTIAL_MODES = ["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"] as const

export type McpCredentialMode = (typeof MCP_CREDENTIAL_MODES)[number]

export const MCP_PENDING_REASONS = [
  "user_authorization_required",
  "credential_unavailable",
  "server_misconfigured",
  "server_unreachable",
  "excluded_by_governance",
] as const

export type McpPendingReason = (typeof MCP_PENDING_REASONS)[number]

export type McpPendingAuthorisation = {
  readonly credentialMode?: string
  readonly reason?: string
}

const CREDENTIAL_MODE_KEYS = {
  none: "mcpPanel.credential.none",
  tenant_shared: "mcpPanel.credential.tenant_shared",
  per_user_oauth: "mcpPanel.credential.per_user_oauth",
  ema: "mcpPanel.credential.ema",
  identity_forward: "mcpPanel.credential.identity_forward",
} as const satisfies Record<McpCredentialMode, string>

const PENDING_REASON_KEYS = {
  user_authorization_required: "mcpPanel.reason.user_authorization_required",
  credential_unavailable: "mcpPanel.reason.credential_unavailable",
  server_misconfigured: "mcpPanel.reason.server_misconfigured",
  server_unreachable: "mcpPanel.reason.server_unreachable",
  excluded_by_governance: "mcpPanel.reason.excluded_by_governance",
} as const satisfies Record<McpPendingReason, string>

const CREDENTIAL_FALLBACK_KEY = "mcpPanel.credential.other"

const REASON_FALLBACK_KEY = "mcpPanel.reason.other"

export type McpPendingLabelKey =
  | (typeof CREDENTIAL_MODE_KEYS)[McpCredentialMode]
  | (typeof PENDING_REASON_KEYS)[McpPendingReason]
  | typeof CREDENTIAL_FALLBACK_KEY
  | typeof REASON_FALLBACK_KEY

export type McpPendingLabel = {
  readonly key: McpPendingLabelKey
  readonly params?: { readonly code: string }
}

function isKnown<T extends string>(known: readonly T[], value: string): value is T {
  return (known as readonly string[]).includes(value)
}

export function mcpCredentialModeLabel(raw: string): McpPendingLabel {
  const mode = raw.trim()
  if (isKnown(MCP_CREDENTIAL_MODES, mode)) return { key: CREDENTIAL_MODE_KEYS[mode] }
  return { key: CREDENTIAL_FALLBACK_KEY, params: { code: mode } }
}

export function mcpPendingReasonLabel(raw: string): McpPendingLabel {
  const reason = raw.trim()
  if (isKnown(MCP_PENDING_REASONS, reason)) return { key: PENDING_REASON_KEYS[reason] }
  return { key: REASON_FALLBACK_KEY, params: { code: reason } }
}

export function mcpPendingLabels(pending: McpPendingAuthorisation | undefined): readonly McpPendingLabel[] {
  const mode = pending?.credentialMode?.trim()
  const reason = pending?.reason?.trim()
  return [...(mode ? [mcpCredentialModeLabel(mode)] : []), ...(reason ? [mcpPendingReasonLabel(reason)] : [])]
}
