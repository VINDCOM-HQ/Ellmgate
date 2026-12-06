import type { McpOauthClientSummary } from "./mcp-server-types"

export const MCP_OAUTH_AUTOMATIC_CHOICE = ""

export const MCP_OAUTH_MANUAL_CHOICE = "__enter-my-own__"

export interface McpOauthApplicationOption {
  readonly value: string
  readonly label: string
}

export interface McpOauthApplicationChoice {
  readonly oauthClientId: string | null
  readonly manualEntry: boolean
}

export function buildMcpOauthApplicationOptions(
  clients: readonly McpOauthClientSummary[],
): readonly McpOauthApplicationOption[] {
  return [
    { value: MCP_OAUTH_AUTOMATIC_CHOICE, label: "Create one automatically" },
    ...clients
      .filter((client) => client.usable && client.id !== MCP_OAUTH_MANUAL_CHOICE)
      .map((client) => ({ value: client.id, label: `${client.label} — ${client.issuer}` })),
    { value: MCP_OAUTH_MANUAL_CHOICE, label: "Enter one I created at the provider..." },
  ]
}

export function resolveMcpOauthApplicationChoice(value: string): McpOauthApplicationChoice {
  const selected = value.trim()
  if (selected === MCP_OAUTH_MANUAL_CHOICE) return { oauthClientId: null, manualEntry: true }
  return { oauthClientId: selected.length > 0 ? selected : null, manualEntry: false }
}

export function selectedMcpOauthApplicationValue(oauthClientId: string | null, manualEntry: boolean): string {
  if (oauthClientId) return oauthClientId
  return manualEntry ? MCP_OAUTH_MANUAL_CHOICE : MCP_OAUTH_AUTOMATIC_CHOICE
}
