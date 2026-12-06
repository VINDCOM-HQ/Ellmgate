import type { SubagentRun } from "@/utils/subagent-runs"

export type RunningToolCall = {
  id: string
  toolName: string
}

export type AwaitingToolApproval = {
  toolName: string
  serverName: string
}

export const AWAITING_APPROVAL_LABEL = "Waiting for your approval…"

function humanizeToolName(toolName: string): string {
  const trimmed = toolName.trim()
  if (!trimmed) return "tool"
  return trimmed.replaceAll("_", " ")
}

export function gatewayChatActivityLabel(input: {
  hasStreamingText: boolean
  hasStreamingReasoning: boolean
  runningSubagents: SubagentRun[]
  runningTools?: RunningToolCall[]
  pendingApprovals?: readonly AwaitingToolApproval[]
}): string {
  if ((input.pendingApprovals ?? []).length > 0) return AWAITING_APPROVAL_LABEL
  const running = input.runningSubagents
  if (running.length === 1) {
    return `Calling ${running[0]!.subagentType}…`
  }
  if (running.length > 1) {
    return `Calling ${running.length} agents…`
  }
  const tools = input.runningTools ?? []
  if (tools.length === 1) {
    return `Using ${humanizeToolName(tools[0]!.toolName)}…`
  }
  if (tools.length > 1) {
    return `Using ${tools.length} tools…`
  }
  if (input.hasStreamingText) {
    return "Writing…"
  }
  if (input.hasStreamingReasoning) {
    return "Reasoning…"
  }
  return "Thinking…"
}

export function truncateThinkingPreview(text: string, maxChars = 600): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars - 1)}…`
}

export function gatewayChatActivityDetail(input: {
  streamingReasoning: string
  runningSubagents: SubagentRun[]
  runningTools?: RunningToolCall[]
  pendingApprovals?: readonly AwaitingToolApproval[]
}): string | null {
  const awaiting = input.pendingApprovals ?? []
  if (awaiting.length > 0) {
    return truncateThinkingPreview(
      awaiting.map((a) => `${humanizeToolName(a.toolName)} on ${a.serverName.trim() || "a server"}`).join(", "),
      240,
    )
  }
  const running = input.runningSubagents
  if (running.length === 1) {
    const description = running[0]!.description.trim()
    if (description.length > 0) return description
    const prompt = running[0]!.prompt.trim()
    if (prompt.length > 0) return truncateThinkingPreview(prompt, 240)
  }
  if (running.length > 1) {
    const names = running.map((run) => run.subagentType).join(", ")
    return truncateThinkingPreview(names, 240)
  }
  const tools = input.runningTools ?? []
  if (tools.length === 1) {
    return humanizeToolName(tools[0]!.toolName)
  }
  if (tools.length > 1) {
    return truncateThinkingPreview(tools.map((t) => humanizeToolName(t.toolName)).join(", "), 240)
  }
  const reasoning = input.streamingReasoning.trim()
  if (reasoning.length > 0) return truncateThinkingPreview(reasoning)
  return null
}
