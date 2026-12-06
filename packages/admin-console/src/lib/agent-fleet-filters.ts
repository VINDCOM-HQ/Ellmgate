import { agentHeartbeatStatus, type AgentFleetStatus } from "#lib/utils/agent-fleet-status.ts"

export type AgentFleetStatusFilter = "" | AgentFleetStatus
export type AgentFleetTypeFilter = "" | "desktop" | "tui" | "vscode" | "webui" | "cli" | "integration"

export const AGENT_FLEET_TYPE_OPTIONS: ReadonlyArray<{ value: Exclude<AgentFleetTypeFilter, "">; label: string }> = [
  { value: "desktop", label: "Desktop" },
  { value: "tui", label: "TUI" },
  { value: "vscode", label: "VS Code" },
  { value: "webui", label: "WebUI" },
  { value: "cli", label: "CLI" },
  { value: "integration", label: "Integration" },
]

export type AgentTypeBadgeVariant = "blue" | "green" | "purple" | "cyan" | "amber" | "gray"

const AGENT_TYPE_BADGES: Readonly<Record<string, { label: string; variant: AgentTypeBadgeVariant }>> = {
  desktop: { label: "Desktop", variant: "blue" },
  tui: { label: "TUI", variant: "green" },
  vscode: { label: "VS Code", variant: "amber" },
  webui: { label: "WebUI", variant: "purple" },
}

export function agentTypeBadge(agentType: string): { label: string; variant: AgentTypeBadgeVariant } {
  return AGENT_TYPE_BADGES[agentType] ?? { label: agentType, variant: "gray" }
}
export type AgentFleetUsageFilter = "" | "with" | "without"
export type AgentFleetSortFilter =
  | "status"
  | "last_seen"
  | "hostname"
  | "user"
  | "tokens"
  | "cost"
  | "uptime"
  | "sessions"

export interface AgentFleetFilterState {
  searchQuery: string
  statusFilter: AgentFleetStatusFilter
  typeFilter: AgentFleetTypeFilter
  usageFilter: AgentFleetUsageFilter
  upnMismatchOnly: boolean
  sortBy: AgentFleetSortFilter
}

export interface AgentFleetFilterItem {
  id: string
  userDisplayName: string | null
  userEmail: string | null
  hostname: string
  machineUpn: string | null
  agentType: string
  sessionCount: number
  uptimeSeconds: number
  upnMismatch: boolean
  lastHeartbeatAt: string | null
  integrationLabel: string | null
}

export interface AgentFleetFilterContext<T extends AgentFleetFilterItem = AgentFleetFilterItem> {
  statusForAgent: (agent: T) => AgentFleetStatus
  usageTokensForAgent: (agent: T) => number
  usageCostForAgent: (agent: T) => number
}

export const defaultAgentFleetFilterState = (): AgentFleetFilterState => ({
  searchQuery: "",
  statusFilter: "",
  typeFilter: "",
  usageFilter: "",
  upnMismatchOnly: false,
  sortBy: "status",
})

export function countActiveAgentFleetFilters(state: AgentFleetFilterState): number {
  let count = 0
  if (state.searchQuery.trim()) count += 1
  if (state.statusFilter) count += 1
  if (state.typeFilter) count += 1
  if (state.usageFilter) count += 1
  if (state.upnMismatchOnly) count += 1
  if (state.sortBy !== "status") count += 1
  return count
}

function statusRank(status: AgentFleetStatus): number {
  if (status === "online") return 0
  if (status === "stale") return 1
  return 2
}

function matchesSearch(agent: AgentFleetFilterItem, query: string): boolean {
  const q = query.toLowerCase()
  if (agent.userDisplayName?.toLowerCase().includes(q)) return true
  if (agent.userEmail?.toLowerCase().includes(q)) return true
  if (agent.hostname.toLowerCase().includes(q)) return true
  if (agent.machineUpn?.toLowerCase().includes(q)) return true
  if (agent.integrationLabel?.toLowerCase().includes(q)) return true
  return false
}

function compareAgents<T extends AgentFleetFilterItem>(
  a: T,
  b: T,
  sortBy: AgentFleetSortFilter,
  context: AgentFleetFilterContext<T>,
): number {
  switch (sortBy) {
    case "last_seen": {
      const aTime = a.lastHeartbeatAt ? new Date(a.lastHeartbeatAt).getTime() : 0
      const bTime = b.lastHeartbeatAt ? new Date(b.lastHeartbeatAt).getTime() : 0
      return bTime - aTime
    }
    case "hostname":
      return a.hostname.localeCompare(b.hostname, undefined, { sensitivity: "base" })
    case "user": {
      const aName = a.userDisplayName ?? a.userEmail ?? ""
      const bName = b.userDisplayName ?? b.userEmail ?? ""
      return aName.localeCompare(bName, undefined, { sensitivity: "base" })
    }
    case "tokens":
      return context.usageTokensForAgent(b) - context.usageTokensForAgent(a)
    case "cost":
      return context.usageCostForAgent(b) - context.usageCostForAgent(a)
    case "uptime":
      return b.uptimeSeconds - a.uptimeSeconds
    case "sessions":
      return b.sessionCount - a.sessionCount
    case "status":
    default: {
      const aStatus = statusRank(context.statusForAgent(a))
      const bStatus = statusRank(context.statusForAgent(b))
      if (aStatus !== bStatus) return aStatus - bStatus
      const aTime = a.lastHeartbeatAt ? new Date(a.lastHeartbeatAt).getTime() : 0
      const bTime = b.lastHeartbeatAt ? new Date(b.lastHeartbeatAt).getTime() : 0
      return bTime - aTime
    }
  }
}

export function filterAndSortAgents<T extends AgentFleetFilterItem>(
  agents: T[],
  state: AgentFleetFilterState,
  context: AgentFleetFilterContext<T>,
): T[] {
  const search = state.searchQuery.trim()
  const filtered = agents.filter((agent) => {
    if (search && !matchesSearch(agent, search)) {
      return false
    }
    if (state.statusFilter && context.statusForAgent(agent) !== state.statusFilter) {
      return false
    }
    if (state.typeFilter && agent.agentType !== state.typeFilter) {
      return false
    }
    const usageTokens = context.usageTokensForAgent(agent)
    if (state.usageFilter === "with" && usageTokens <= 0) {
      return false
    }
    if (state.usageFilter === "without" && usageTokens > 0) {
      return false
    }
    if (state.upnMismatchOnly && !agent.upnMismatch) {
      return false
    }
    return true
  })

  return [...filtered].sort((a, b) => compareAgents(a, b, state.sortBy, context))
}

export function defaultAgentFleetFilterContext(nowMs = Date.now()): AgentFleetFilterContext {
  return {
    statusForAgent: (agent) => agentHeartbeatStatus(agent.lastHeartbeatAt, nowMs),
    usageTokensForAgent: () => 0,
    usageCostForAgent: () => 0,
  }
}
