import type { z } from "zod"
import type {
  zHarnessTriggerOutcome,
  zImprovementPhase,
  zImprovementProbeStatus,
  zSubAgentStatus,
} from "@ellmgate-ai/sdk/engine-zod"
import { displayName, triggerEventText } from "../panel/harness-labels"
import type { TriggerRan } from "./harness-store"

export type SubAgentStatus = z.infer<typeof zSubAgentStatus>
type Outcome = z.infer<typeof zHarnessTriggerOutcome>
type Phase = z.infer<typeof zImprovementPhase>
type ProbeStatus = z.infer<typeof zImprovementProbeStatus>

export type Tone = "neutral" | "running" | "waiting" | "success" | "error"

export function costText(costUsd: number): string {
  if (costUsd > 0 && costUsd < 0.01) return "<$0.01"
  return `$${costUsd.toFixed(2)}`
}

export function subAgentStatusText(status: SubAgentStatus): string {
  switch (status) {
    case "queued":
      return "Queued"
    case "running":
      return "Running"
    case "waiting":
      return "Waiting on you"
    case "finished":
      return "Finished"
    case "failed":
      return "Failed"
    case "stopped":
      return "Stopped"
  }
}

export function statusTone(status: SubAgentStatus | ProbeStatus): Tone {
  switch (status) {
    case "running":
      return "running"
    case "waiting":
      return "waiting"
    case "finished":
      return "success"
    case "failed":
      return "error"
    case "queued":
    case "stopped":
      return "neutral"
  }
}

export function probeStatusText(status: ProbeStatus): string {
  return status === "waiting" ? "Waiting to start" : subAgentStatusText(status)
}

export function phaseText(phase: Phase): string {
  switch (phase) {
    case "starting":
      return "Starting"
    case "base":
      return "Base attempt"
    case "proposing":
      return "Proposing other approaches"
    case "probing":
      return "Trying approaches"
    case "composing":
      return "Combining approaches"
    case "selecting":
      return "Choosing the best attempt"
    case "applying":
      return "Applying the chosen attempt"
    case "reflecting":
      return "Looking for a lesson"
    case "finished":
      return "Finished"
  }
}

function outcomeText(outcome: Outcome, exitCode: number | undefined): string {
  switch (outcome) {
    case "passed":
      return "passed"
    case "failed":
      return exitCode === undefined ? "failed" : `failed (exit ${exitCode})`
    case "delegated":
      return "started a review"
    case "reminded":
      return "sent a reminder"
    case "rejected":
      return "was rejected"
    case "denied":
      return "was denied by policy"
    case "stopped":
      return "was stopped"
    case "not_run":
      return "did not run"
    case "limit":
      return "reached its run limit"
    case "unknown_script":
      return "is not a known check script"
    case "digest_mismatch":
      return "did not match the approved script"
    case "stage_failed":
      return "could not be prepared"
    case "unsupported_shell":
      return "needs a shell this device does not have"
    case "delegation_refused":
      return "could not start its reviewer"
  }
}

export function outcomeTone(outcome: Outcome): Tone {
  if (outcome === "passed") return "success"
  if (outcome === "failed" || outcome === "denied" || outcome === "rejected" || outcome === "digest_mismatch") {
    return "error"
  }
  return "neutral"
}

function subjectText(result: TriggerRan): string {
  switch (result.action) {
    case "run_script":
      return `Harness check \`${displayName(result.name)}\``
    case "delegate_check":
      return `Review by \`${displayName(result.name)}\``
    case "remind":
      return "Harness reminder"
  }
}

export function triggerResultText(result: TriggerRan, openSessionId: string | undefined): string {
  const where = result.sessionId === openSessionId ? "" : " in a sub-agent"
  return `${subjectText(result)} ${outcomeText(result.outcome, result.exitCode)} · ${triggerEventText(result.event)}${where}`
}
