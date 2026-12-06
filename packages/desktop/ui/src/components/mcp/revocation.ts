import { mcpStateOf, type McpInventory, type McpServerState } from "./inventory"

export const MCP_REVOCATION_CODES = [
  "mcp_policy_stale",
  "mcp_server_unknown",
  "mcp_server_unidentified",
  "mcp_gateway_unreachable",
  "mcp_gateway_unauthenticated",
  "mcp_revocation_denied",
  "mcp_revocation_rate_limited",
  "mcp_revocation_unavailable",
  "mcp_revocation_rejected",
  "mcp_revocation_unusable",
] as const

export type McpRevocationCode = (typeof MCP_REVOCATION_CODES)[number]

const REFUSAL_MESSAGE_KEYS = {
  mcp_policy_stale: "mcpPanel.revoke.refusal.policyStale",
  mcp_server_unknown: "mcpPanel.revoke.refusal.serverUnknown",
  mcp_server_unidentified: "mcpPanel.revoke.refusal.serverUnidentified",
  mcp_gateway_unreachable: "mcpPanel.revoke.refusal.gatewayUnreachable",
  mcp_gateway_unauthenticated: "mcpPanel.revoke.refusal.gatewayUnauthenticated",
  mcp_revocation_denied: "mcpPanel.revoke.refusal.denied",
  mcp_revocation_rate_limited: "mcpPanel.revoke.refusal.rateLimited",
  mcp_revocation_unavailable: "mcpPanel.revoke.refusal.vaultUnavailable",
  mcp_revocation_rejected: "mcpPanel.revoke.refusal.rejected",
  mcp_revocation_unusable: "mcpPanel.revoke.refusal.unconfirmed",
} as const satisfies Record<McpRevocationCode, string>

export const MCP_REVOCATION_UNKNOWN_KEY = "mcpPanel.revoke.refusal.unknown"

const WORKING_KEY = "mcpPanel.revoke.working"

const DONE_KEY = "mcpPanel.revoke.done"

const NOTHING_STORED_KEY = "mcpPanel.revoke.nothingStored"

const ACTION_KEY = "mcpPanel.revoke.action"

const REVOCABLE_STATES: readonly McpServerState[] = ["ready", "withheld", "unavailable"]

export type McpRevocationMessageKey =
  | (typeof REFUSAL_MESSAGE_KEYS)[McpRevocationCode]
  | typeof MCP_REVOCATION_UNKNOWN_KEY

export type McpRevocationOutcome =
  | { readonly kind: "revoked"; readonly serverName: string; readonly nothingStored: boolean }
  | {
      readonly kind: "refused"
      readonly serverName: string
      readonly code: McpRevocationCode | undefined
      readonly messageKey: McpRevocationMessageKey
    }

export type McpRevocationStatus =
  | { readonly kind: "working"; readonly messageKey: typeof WORKING_KEY }
  | { readonly kind: "revoked"; readonly messageKey: typeof DONE_KEY | typeof NOTHING_STORED_KEY }
  | { readonly kind: "refused"; readonly messageKey: McpRevocationMessageKey }

export type McpRevocationView = {
  readonly actionKey: typeof ACTION_KEY
  readonly status?: McpRevocationStatus
}

export function readMcpRevocationCode(value: unknown): McpRevocationCode | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return MCP_REVOCATION_CODES.find((code) => code === trimmed)
}

export function mcpRevocationMessageKey(code: McpRevocationCode | undefined): McpRevocationMessageKey {
  return code ? REFUSAL_MESSAGE_KEYS[code] : MCP_REVOCATION_UNKNOWN_KEY
}

export function mcpIsRevocable(state: McpServerState): boolean {
  return REVOCABLE_STATES.includes(state)
}

export function mcpRevocationView(outcome: McpRevocationOutcome | undefined, busy: boolean): McpRevocationView {
  const status = revocationStatus(outcome, busy)
  return status ? { actionKey: ACTION_KEY, status } : { actionKey: ACTION_KEY }
}

export function retainedMcpRevocations(
  outcomes: Readonly<Record<string, McpRevocationOutcome>>,
  inventory: McpInventory,
): Record<string, McpRevocationOutcome> {
  return Object.fromEntries(
    Object.entries(outcomes).filter(([serverName]) => {
      const state = mcpStateOf(inventory, serverName)
      return state !== undefined && mcpIsRevocable(state)
    }),
  )
}

function revocationStatus(outcome: McpRevocationOutcome | undefined, busy: boolean): McpRevocationStatus | undefined {
  if (busy) return { kind: "working", messageKey: WORKING_KEY }
  if (!outcome) return undefined
  if (outcome.kind === "refused") return { kind: "refused", messageKey: outcome.messageKey }
  return {
    kind: "revoked",
    messageKey: outcome.nothingStored ? NOTHING_STORED_KEY : DONE_KEY,
  }
}
