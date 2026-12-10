import type { AgentFleetStatus } from "#lib/utils/agent-fleet-status.ts"
import type { AgentUpdateBadgeVariant, AgentUpdateStatus } from "#lib/agent-update-status.ts"

export type FleetTone = AgentUpdateBadgeVariant

export interface FleetAgentRow {
  readonly id: string
  readonly userId: string
  readonly enrollmentActivationId: string | null
  readonly userEmail: string | null
  readonly userDisplayName: string | null
  readonly hostname: string
  readonly machineUpn: string | null
  readonly agentVersion: string
  readonly engineVersion: string | null
  readonly configStatus: string | null
  readonly configContract: number | null
  readonly updateStatus: AgentUpdateStatus | null
  readonly agentType: string
  readonly sessionCount: number
  readonly uptimeSeconds: number
  readonly upnMismatch: boolean
  readonly lastHeartbeatAt: string | null
  readonly revokedAt: string | null
  readonly createdAt: string
  readonly integrationKeyId: string | null
  readonly integrationLabel: string | null
}

export interface FleetStatusView {
  readonly label: string
  readonly variant: FleetTone
  readonly description: string
}

const CONNECTION_VIEWS: Readonly<Record<AgentFleetStatus, FleetStatusView>> = {
  online: { label: "Online", variant: "green", description: "Sent a heartbeat in the last 2 minutes." },
  stale: { label: "Stale", variant: "amber", description: "No heartbeat for 2 to 10 minutes." },
  offline: { label: "Offline", variant: "gray", description: "No heartbeat for 10 minutes or more." },
}

export const REVOKED_VIEW: FleetStatusView = {
  label: "Revoked",
  variant: "red",
  description: "Blocked from the agent until an administrator restores it.",
}

export const CONNECTION_STATUSES: readonly AgentFleetStatus[] = ["online", "stale", "offline"]

export function connectionStatusView(status: AgentFleetStatus): FleetStatusView {
  return CONNECTION_VIEWS[status]
}

export interface FleetConnectionCounts {
  readonly total: number
  readonly online: number
  readonly stale: number
  readonly offline: number
}

export function countConnections<T>(agents: readonly T[], statusOf: (agent: T) => AgentFleetStatus): FleetConnectionCounts {
  const statuses = agents.map(statusOf)
  const count = (status: AgentFleetStatus) => statuses.filter((value) => value === status).length
  return { total: agents.length, online: count("online"), stale: count("stale"), offline: count("offline") }
}

interface CleanableRegistration {
  readonly agentType: string
  readonly revokedAt: string | null
}

export function countCleanableOffline<T extends CleanableRegistration>(
  agents: readonly T[],
  statusOf: (agent: T) => AgentFleetStatus,
): number {
  return agents.filter((agent) => agent.agentType !== "integration" && !agent.revokedAt && statusOf(agent) === "offline")
    .length
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function formatRelativeTime(value: string | null, nowMs: number): string {
  if (!value) return "Never"
  const at = new Date(value).getTime()
  if (Number.isNaN(at)) return "Unknown"
  const diff = Math.max(0, nowMs - at)
  if (diff < 10 * SECOND) return "Just now"
  if (diff < MINUTE) return `${Math.floor(diff / SECOND)}s ago`
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m ago`
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`
  if (diff < 30 * DAY) return `${Math.floor(diff / DAY)}d ago`
  return formatDate(value)
}

const DATE_TIME = { dateStyle: "medium", timeStyle: "short" } as const
const DATE_ONLY = { dateStyle: "medium" } as const

export function formatDateTime(value: string | null, locale?: string): string {
  if (!value) return "Never"
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return "Unknown"
  return new Intl.DateTimeFormat(locale, DATE_TIME).format(at)
}

export function formatDate(value: string, locale?: string): string {
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return "Unknown"
  return new Intl.DateTimeFormat(locale, DATE_ONLY).format(at)
}

export function formatUptime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  if (whole < 60) return `${whole}s`
  if (whole < 3600) return `${Math.floor(whole / 60)}m`
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  if (hours < 24) return `${hours}h ${minutes}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`
  return String(count)
}

export function formatCost(microCents: number): string {
  return `$${(microCents / 100_000_000).toFixed(2)}`
}

export function pluralize(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}
