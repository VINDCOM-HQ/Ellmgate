import { stateLabel, type McpGate, type McpSeverity, type McpState, type McpTone } from "./inventory"

export interface StatePresentation {
  label: string
  icon: string
  color?: string
  tone: McpTone
  explanation: string
}

export interface SeverityPresentation {
  label: string
  icon: string
  tone: McpTone
}

export function statePresentation(state: McpState): StatePresentation {
  return { label: stateLabel(state), ...stateAppearance(state) }
}

export function severityPresentation(severity: McpSeverity): SeverityPresentation {
  switch (severity) {
    case "read":
      return { label: "read", icon: "eye", tone: "muted" }
    case "unknown":
      return { label: "unknown", icon: "question", tone: "warn" }
    case "destructive":
      return { label: "destructive", icon: "flame", tone: "error" }
    case "forced":
      return { label: "forced", icon: "law", tone: "warn" }
  }
}

function stateAppearance(state: McpState): Omit<StatePresentation, "label"> {
  switch (state) {
    case "ready":
      return {
        icon: "pass-filled",
        color: "charts.green",
        tone: "ok",
        explanation: "Connected. Its tools are offered to the model.",
      }
    case "needsAuth":
      return {
        icon: "key",
        color: "list.warningForeground",
        tone: "warn",
        explanation: "The gateway needs your authorisation before this server's tools can be used.",
      }
    case "unavailable":
      return {
        icon: "error",
        color: "list.errorForeground",
        tone: "error",
        explanation: "The gateway is not offering this server. Its tools are not available.",
      }
    case "stale":
      return {
        icon: "warning",
        color: "list.errorForeground",
        tone: "error",
        explanation:
          "The MCP policy is past its freshness ceiling, so MCP calls are refused. Local tools are unaffected.",
      }
    case "unreachable":
      return {
        icon: "question",
        color: "list.errorForeground",
        tone: "error",
        explanation: "The engine has not answered, so MCP status is unknown. Local tools are unaffected.",
      }
  }
}

export function gateLabel(gate: McpGate): string {
  return gate === "human" ? "human gate" : ""
}

export function toneColor(tone: McpTone): string | undefined {
  if (tone === "ok") return "charts.green"
  if (tone === "warn") return "list.warningForeground"
  if (tone === "error") return "list.errorForeground"
  return undefined
}
