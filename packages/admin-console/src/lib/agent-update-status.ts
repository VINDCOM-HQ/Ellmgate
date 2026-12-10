import { z } from "zod"

export const AgentUpdateStatus = z.enum([
  "update_required",
  "console_update_required",
  "update_available",
  "up_to_date",
  "unknown",
])
export type AgentUpdateStatus = z.infer<typeof AgentUpdateStatus>

export type AgentUpdateFilter = "" | AgentUpdateStatus

export type AgentUpdateBadgeVariant = "red" | "amber" | "blue" | "green" | "gray"

export interface AgentUpdateStatusView {
  readonly label: string
  readonly variant: AgentUpdateBadgeVariant
  readonly description: string
}

const STATUS_VIEWS: Readonly<Record<AgentUpdateStatus, AgentUpdateStatusView>> = {
  update_required: {
    label: "Update required",
    variant: "red",
    description:
      "This client cannot apply your organisation's current policy, so it will not run until it is updated to a newer version of Ellmgate.",
  },
  console_update_required: {
    label: "Console update required",
    variant: "amber",
    description:
      "This client is newer than this console. It keeps working, but the console may not understand everything it reports until the console is updated.",
  },
  update_available: {
    label: "Update available",
    variant: "blue",
    description:
      "This client is older than this console but can apply the current policy. Some newer features may not work on it until it is updated.",
  },
  up_to_date: {
    label: "Up to date",
    variant: "green",
    description: "This client matches this console's version and can apply the current policy.",
  },
  unknown: {
    label: "Unknown",
    variant: "gray",
    description: "This client has not reported its version or whether it can apply the current policy.",
  },
}

export const AGENT_UPDATE_FILTER_OPTIONS: ReadonlyArray<{ value: AgentUpdateStatus; label: string }> =
  AgentUpdateStatus.options.map((value) => ({ value, label: STATUS_VIEWS[value].label }))

export function agentUpdateStatusView(status: AgentUpdateStatus): AgentUpdateStatusView {
  return STATUS_VIEWS[status]
}

const CONFIG_STATUS_LABELS: Readonly<Record<string, string>> = {
  engine_update_required: "Engine too old for the current policy",
  config_format_unsupported: "Policy format not supported",
}

export function configStatusLabel(configStatus: string | null): string | null {
  if (configStatus === null) return null
  return CONFIG_STATUS_LABELS[configStatus] ?? "Policy refused"
}

const SIGNAL_REASON_LABELS: Readonly<Record<string, string>> = {
  config_contract_newer: "Asked for a newer policy contract than this console has",
  audit_content_unknown: "Sent audit records this console does not recognise",
  audit_event_id_unknown: "Sent audit event ids this console does not recognise",
}

export function signalReasonLabel(reason: string): string {
  return SIGNAL_REASON_LABELS[reason] ?? "Sent something this console does not recognise"
}

export type AgentUpdateSummary = Readonly<Record<AgentUpdateStatus, number>> & { readonly total: number }

type Rated = { readonly updateStatus: AgentUpdateStatus | null }

export function summarizeAgentUpdates(agents: ReadonlyArray<Rated>): AgentUpdateSummary {
  const rated = agents.flatMap((agent) => (agent.updateStatus === null ? [] : [agent.updateStatus]))
  const count = (status: AgentUpdateStatus) => rated.filter((value) => value === status).length
  return {
    update_required: count("update_required"),
    console_update_required: count("console_update_required"),
    update_available: count("update_available"),
    up_to_date: count("up_to_date"),
    unknown: count("unknown"),
    total: rated.length,
  }
}

export function updatesNeedingAttention(summary: AgentUpdateSummary): number {
  return summary.update_required + summary.console_update_required + summary.update_available
}

export function parseUpdateFilter(value: string | null): AgentUpdateFilter {
  const parsed = AgentUpdateStatus.safeParse(value)
  return parsed.success ? parsed.data : ""
}

export function filterByUpdateStatus<T extends Rated>(agents: readonly T[], filter: AgentUpdateFilter): T[] {
  if (filter === "") return [...agents]
  return agents.filter((agent) => agent.updateStatus === filter)
}
