export type AgentFleetStatus = "online" | "stale" | "offline"

export const AGENT_ONLINE_THRESHOLD_MS = 2 * 60 * 1000
export const AGENT_STALE_THRESHOLD_MS = 10 * 60 * 1000

export interface AgentFleetSummary {
  total: number
  online: number
  stale: number
  offline: number
  utilizationPercent: number
}

export function agentHeartbeatStatus(lastHeartbeat: string | Date | null, nowMs = Date.now()): AgentFleetStatus {
  if (!lastHeartbeat) return "offline"
  const diffMs = nowMs - new Date(lastHeartbeat).getTime()
  if (diffMs < AGENT_ONLINE_THRESHOLD_MS) return "online"
  if (diffMs < AGENT_STALE_THRESHOLD_MS) return "stale"
  return "offline"
}

export function summarizeAgentFleet(
  agents: ReadonlyArray<{ lastHeartbeatAt: string | Date | null }>,
  nowMs = Date.now(),
): AgentFleetSummary {
  let online = 0
  let stale = 0
  let offline = 0

  for (const agent of agents) {
    const status = agentHeartbeatStatus(agent.lastHeartbeatAt, nowMs)
    if (status === "online") online += 1
    else if (status === "stale") stale += 1
    else offline += 1
  }

  const total = agents.length
  const utilizationPercent = total > 0 ? Math.round((online / total) * 1000) / 10 : 0

  return { total, online, stale, offline, utilizationPercent }
}

export function fleetSegmentPercent(count: number, total: number): number {
  if (total <= 0 || count <= 0) return 0
  return (count / total) * 100
}
