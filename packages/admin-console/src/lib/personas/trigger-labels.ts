import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

export type TriggerEvent = AgentHarness.Trigger["event"]
export type TriggerKind = AgentHarness.Trigger["action"]["kind"]

export const TRIGGER_EVENTS: readonly { value: TriggerEvent; label: string }[] = [
  { value: "file_changed", label: "After a file changes" },
  { value: "subagent_finished", label: "After a sub-agent finishes" },
  { value: "check_failed", label: "After a check fails" },
  { value: "before_finish", label: "Before the agent says it is done" },
]

export const TRIGGER_ACTIONS: readonly { value: TriggerKind; label: string }[] = [
  { value: "run_script", label: "Run a check script" },
  { value: "delegate_check", label: "Hand a check to a sub-agent" },
  { value: "remind", label: "Add a reminder to the agent's context" },
]
