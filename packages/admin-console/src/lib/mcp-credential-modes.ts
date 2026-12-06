export const MCP_SELECTABLE_CREDENTIAL_MODES = ["none", "tenant_shared", "per_user_oauth"] as const

export type McpSelectableCredentialMode = (typeof MCP_SELECTABLE_CREDENTIAL_MODES)[number]

export interface McpCredentialModeOption {
  readonly value: McpSelectableCredentialMode
  readonly label: string
  readonly description: string
}

export const MCP_CREDENTIAL_MODE_OPTIONS: readonly McpCredentialModeOption[] = [
  {
    value: "none",
    label: "None",
    description: "The endpoint is open, or it authenticates from a non-secret header you set below.",
  },
  {
    value: "tenant_shared",
    label: "Shared API key",
    description: "One key this deployment holds for everyone. For servers that cannot do OAuth.",
  },
  {
    value: "per_user_oauth",
    label: "Per-user OAuth",
    description: "Each person authorises with their own account. Needs an OAuth application.",
  },
]

export function isSelectableMcpCredentialMode(value: string): value is McpSelectableCredentialMode {
  return (MCP_SELECTABLE_CREDENTIAL_MODES as readonly string[]).includes(value)
}

export function toSelectableMcpCredentialMode(value: string | null | undefined): McpSelectableCredentialMode {
  return typeof value === "string" && isSelectableMcpCredentialMode(value) ? value : "none"
}
