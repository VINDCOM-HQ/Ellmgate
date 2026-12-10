import type { AgentUpdateStatus } from "#lib/agent-update-status.ts"

export interface AgentDetailCallout {
  readonly tone: "error" | "warning"
  readonly title: string
  readonly body: string
  readonly testId: string
}

interface CalloutSource {
  readonly updateStatus: AgentUpdateStatus | null
  readonly consoleVersion: string
}

export function agentDetailCallout(agent: CalloutSource): AgentDetailCallout | null {
  if (agent.updateStatus === "update_required") {
    return {
      tone: "error",
      title: "Update Ellmgate on this device",
      body: "It cannot apply your organisation's current policy, so it will not run. The person using it is asked to contact IT.",
      testId: "agent-update-required",
    }
  }
  if (agent.updateStatus === "console_update_required") {
    return {
      tone: "warning",
      title: "Update this console",
      body: `This client is newer than this console (${agent.consoleVersion}). It keeps working, but the console may not understand everything it reports.`,
      testId: "agent-console-update-required",
    }
  }
  return null
}
