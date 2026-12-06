export type SessionSourceBadgeVariant = "blue" | "green" | "purple" | "cyan" | "gray" | "amber"

export const UNKNOWN_SESSION_SOURCE = "unknown"

const KNOWN_AGENT_TYPES = new Set([
  "desktop",
  "tui",
  "vscode",
  "webui",
  "cli",
  "integration",
  "console_assistant",
  "admin_chat",
  UNKNOWN_SESSION_SOURCE,
])

export function sessionSourceBadgeVariant(agentType: string): SessionSourceBadgeVariant {
  if (agentType === "desktop") return "blue"
  if (agentType === "tui") return "green"
  if (agentType === "webui") return "purple"
  if (agentType === "console_assistant") return "amber"
  if (agentType === "admin_chat") return "gray"
  if (agentType === "integration") return "cyan"
  if (agentType === "vscode") return "blue"
  if (agentType === UNKNOWN_SESSION_SOURCE) return "gray"
  if (!KNOWN_AGENT_TYPES.has(agentType)) return "cyan"
  return "gray"
}

export function sessionSourceLabel(agentType: string): string {
  if (agentType === "desktop") return "Desktop"
  if (agentType === "tui") return "TUI"
  if (agentType === "webui") return "WebUI"
  if (agentType === "console_assistant") return "Console Assistant"
  if (agentType === "admin_chat") return "Admin Chat"
  if (agentType === "cli") return "CLI"
  if (agentType === "integration") return "Integration"
  if (agentType === "vscode") return "VS Code"
  if (agentType === UNKNOWN_SESSION_SOURCE) return "Unknown"
  return agentType
}

export function sessionSourceTypesFromAggregate(agentTypes: string | null | undefined): string[] {
  const values = splitList(agentTypes)
  return values.length > 0 ? values : [UNKNOWN_SESSION_SOURCE]
}

function splitList(value: string | null | undefined): string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ]
}

export function sessionSourceTypesFromObservability(
  agentTypes: string | null | undefined,
  usageSources: string | null | undefined,
): string[] {
  const usage = splitList(usageSources)

  if (usage.includes("console_assistant")) return ["console_assistant"]
  if (usage.includes("admin_chat")) return ["admin_chat"]
  if (usage.length > 0) return usage

  return sessionSourceTypesFromAggregate(agentTypes)
}

export function integrationFleetTypeLabel(params: { integrationLabel: string | null; hostname: string }): string {
  return params.integrationLabel?.trim() || params.hostname.trim() || "Integration"
}
