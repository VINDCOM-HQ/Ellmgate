import { isValidMcpServerSlug } from "#schema"
import { consoleCanDiscoverMcpCredentialMode } from "./mcp-discovery-cadence"

export const mcpDiscoveryRequeueReasons = ["created", "connection_changed", "newly_eligible"] as const

export type McpDiscoveryRequeueReason = (typeof mcpDiscoveryRequeueReasons)[number]

export interface McpDiscoveryRequeueState {
  readonly type: string
  readonly url: string | null
  readonly slug: string
  readonly credentialMode: string
  readonly enabled: boolean
  readonly approvalState: string
  readonly connectTimeoutMs: number
  readonly headers: Record<string, string>
}

export interface McpDiscoveryRequeueInput {
  readonly before: McpDiscoveryRequeueState | null
  readonly after: McpDiscoveryRequeueState
  readonly credentialTouched: boolean
  readonly hasSyncedCatalogue: boolean
}

function isHttpsEndpoint(url: string | null): url is string {
  if (!url) return false
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

export function consoleCanDiscoverMcpServer(server: McpDiscoveryRequeueState): boolean {
  return (
    server.type === "remote" &&
    server.enabled &&
    server.approvalState === "approved" &&
    isHttpsEndpoint(server.url) &&
    isValidMcpServerSlug(server.slug) &&
    consoleCanDiscoverMcpCredentialMode(server.credentialMode)
  )
}

function headersMatch(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key, index) => rightKeys[index] === key && left[key] === right[key])
}

function connectionChanged(before: McpDiscoveryRequeueState, after: McpDiscoveryRequeueState): boolean {
  return (
    before.url !== after.url ||
    before.slug !== after.slug ||
    before.credentialMode !== after.credentialMode ||
    before.connectTimeoutMs !== after.connectTimeoutMs ||
    !headersMatch(before.headers, after.headers)
  )
}

export function mcpDiscoveryRequeueReason(input: McpDiscoveryRequeueInput): McpDiscoveryRequeueReason | null {
  if (!consoleCanDiscoverMcpServer(input.after)) return null
  if (input.before === null) return "created"
  if (input.credentialTouched || connectionChanged(input.before, input.after)) return "connection_changed"
  if (!consoleCanDiscoverMcpServer(input.before) && !input.hasSyncedCatalogue) return "newly_eligible"
  return null
}
