import type { IconProps } from "@ellmgate-ai/ui/display/icon"
import { mcpIsRevocable } from "./revocation"
import { mcpPendingLabels, type McpPendingLabel } from "./pending-labels"
import {
  mcpEffectiveState,
  mcpIsAuthorisable,
  mcpToolShortName,
  mcpToolsForServer,
  type McpGate,
  type McpInventory,
  type McpServerState,
  type McpSeverity,
} from "./inventory"

export type McpTone = "success" | "warning" | "critical" | "muted"

export type McpStateLabelKey = (typeof STATE_LABEL_KEYS)[McpServerState]

export type McpStateHintKey = (typeof STATE_HINT_KEYS)[McpServerState]

export type McpSeverityLabelKey = (typeof SEVERITY_LABEL_KEYS)[McpSeverity]

export type McpToolView = {
  readonly wireName: string
  readonly shortName: string
  readonly severity: McpSeverity
  readonly severityLabelKey: McpSeverityLabelKey
  readonly severityTone: McpTone
  readonly gate: McpGate
}

export type McpServerRowView = {
  readonly name: string
  readonly state: McpServerState
  readonly tone: McpTone
  readonly icon: IconProps["name"]
  readonly labelKey: McpStateLabelKey
  readonly hintKey: McpStateHintKey
  readonly detail?: string
  readonly reportedStatus?: string
  readonly pendingLabels: readonly McpPendingLabel[]
  readonly toolCount: number
  readonly gate: McpGate
  readonly tools: readonly McpToolView[]
  readonly offered: boolean
  readonly needsAuthorisation: boolean
  readonly canRevoke: boolean
}

const STATE_LABEL_KEYS = {
  ready: "mcpPanel.state.ready",
  needs_auth: "mcpPanel.state.needs_auth",
  unavailable: "mcpPanel.state.unavailable",
  withheld: "mcpPanel.state.withheld",
  stale: "mcpPanel.state.stale",
  unreachable: "mcpPanel.state.unreachable",
} as const satisfies Record<McpServerState, string>

const STATE_HINT_KEYS = {
  ready: "mcpPanel.hint.ready",
  needs_auth: "mcpPanel.hint.needs_auth",
  unavailable: "mcpPanel.hint.unavailable",
  withheld: "mcpPanel.hint.withheld",
  stale: "mcpPanel.hint.stale",
  unreachable: "mcpPanel.hint.unreachable",
} as const satisfies Record<McpServerState, string>

const STATE_ICONS = {
  ready: "circle-check",
  needs_auth: "link",
  unavailable: "circle-x",
  withheld: "circle-ban-sign",
  stale: "stop",
  unreachable: "help",
} as const satisfies Record<McpServerState, IconProps["name"]>

const STATE_TONES = {
  ready: "success",
  needs_auth: "warning",
  unavailable: "critical",
  withheld: "muted",
  stale: "critical",
  unreachable: "critical",
} as const satisfies Record<McpServerState, McpTone>

const SEVERITY_LABEL_KEYS = {
  read: "mcpPanel.severity.read",
  unknown: "mcpPanel.severity.unknown",
  destructive: "mcpPanel.severity.destructive",
  forced: "mcpPanel.severity.forced",
} as const satisfies Record<McpSeverity, string>

const SEVERITY_TONES = {
  read: "muted",
  unknown: "warning",
  destructive: "critical",
  forced: "warning",
} as const satisfies Record<McpSeverity, McpTone>

const TONE_CLASSES = {
  success: "text-success",
  warning: "text-warning",
  critical: "text-destructive",
  muted: "text-subtle-foreground",
} as const satisfies Record<McpTone, string>

const TONE_DOT_CLASSES = {
  success: "bg-success",
  warning: "bg-warning",
  critical: "bg-destructive",
  muted: "bg-subtle-foreground",
} as const satisfies Record<McpTone, string>

export function mcpStateLabelKey(state: McpServerState): McpStateLabelKey {
  return STATE_LABEL_KEYS[state]
}

export function mcpStateHintKey(state: McpServerState): McpStateHintKey {
  return STATE_HINT_KEYS[state]
}

export function mcpStateIcon(state: McpServerState): IconProps["name"] {
  return STATE_ICONS[state]
}

export function mcpStateTone(state: McpServerState): McpTone {
  return STATE_TONES[state]
}

export function mcpSeverityLabelKey(severity: McpSeverity): McpSeverityLabelKey {
  return SEVERITY_LABEL_KEYS[severity]
}

export function mcpSeverityTone(severity: McpSeverity): McpTone {
  return SEVERITY_TONES[severity]
}

export function mcpToneClass(tone: McpTone): string {
  return TONE_CLASSES[tone]
}

export function mcpToneDotClass(tone: McpTone): string {
  return TONE_DOT_CLASSES[tone]
}

export function mcpServerRowViews(inventory: McpInventory): readonly McpServerRowView[] {
  return inventory.servers.map((server) => {
    const state = mcpEffectiveState(inventory, server)
    return {
      name: server.name,
      state,
      tone: mcpStateTone(state),
      icon: mcpStateIcon(state),
      labelKey: mcpStateLabelKey(state),
      hintKey: mcpStateHintKey(state),
      detail: server.detail,
      reportedStatus: server.reportedStatus,
      pendingLabels: mcpPendingLabels(server.pending),
      toolCount: server.toolCount,
      gate: server.gate,
      tools: toolViews(inventory, server.name),
      offered: state === "ready",
      needsAuthorisation: mcpIsAuthorisable(state),
      canRevoke: mcpIsRevocable(state),
    }
  })
}

function toolViews(inventory: McpInventory, serverName: string): readonly McpToolView[] {
  return mcpToolsForServer(inventory, serverName)
    .map((tool) => ({
      wireName: tool.wireName,
      shortName: mcpToolShortName(tool),
      severity: tool.severity,
      severityLabelKey: mcpSeverityLabelKey(tool.severity),
      severityTone: mcpSeverityTone(tool.severity),
      gate: tool.gate,
    }))
    .sort((a, b) => a.shortName.localeCompare(b.shortName))
}
