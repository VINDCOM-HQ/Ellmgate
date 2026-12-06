import type { McpCredentialMode, McpDiscoveryStatus } from "#schema"

export const MCP_DISCOVERY_SWEEP_INTERVAL_MS = 60_000

export const MCP_DISCOVERY_SUCCESS_INTERVAL_MS = 6 * 60 * 60_000

export const MCP_DISCOVERY_RETRY_BASE_MS = 5 * 60_000

export const MCP_DISCOVERY_RETRY_CEILING_MS = 24 * 60 * 60_000

export const MCP_DISCOVERY_CLAIM_LEASE_MS = 10 * 60_000

export const MCP_DISCOVERY_SWEEP_BATCH = 25

export const MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES = ["none", "tenant_shared"] as const

export type McpDiscoveryConsoleCredentialMode = (typeof MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES)[number]

export interface McpDiscoverySchedule {
  readonly consecutiveFailureCount: number
  readonly nextAttemptAt: Date
}

function wholeCount(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value < 0 ? 0 : Math.trunc(value)
}

export function mcpDiscoveryRetryBackoffMs(consecutiveFailures: number): number {
  const attempt = Math.max(wholeCount(consecutiveFailures), 1)
  const doublings = Math.min(attempt - 1, 32)
  const delay = MCP_DISCOVERY_RETRY_BASE_MS * 2 ** doublings
  return Math.min(delay, MCP_DISCOVERY_RETRY_CEILING_MS)
}

export function nextMcpDiscoverySchedule(input: {
  status: McpDiscoveryStatus
  consecutiveFailureCount: number
  now: Date
}): McpDiscoverySchedule {
  if (input.status === "synced") {
    return {
      consecutiveFailureCount: 0,
      nextAttemptAt: new Date(input.now.getTime() + MCP_DISCOVERY_SUCCESS_INTERVAL_MS),
    }
  }
  const consecutiveFailureCount = wholeCount(input.consecutiveFailureCount) + 1
  return {
    consecutiveFailureCount,
    nextAttemptAt: new Date(input.now.getTime() + mcpDiscoveryRetryBackoffMs(consecutiveFailureCount)),
  }
}

export function isMcpDiscoveryDue(input: { nextAttemptAt: Date | null; now: Date }): boolean {
  if (input.nextAttemptAt === null) return true
  return input.nextAttemptAt.getTime() <= input.now.getTime()
}

export function mcpAutomaticDiscoveryEnabled(): boolean {
  return process.env.MCP_DISCOVERY_SCHEDULER_ENABLED !== "false"
}

export function consoleCanDiscoverMcpCredentialMode(
  mode: McpCredentialMode | string,
): mode is McpDiscoveryConsoleCredentialMode {
  return MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES.some((candidate) => candidate === mode)
}
