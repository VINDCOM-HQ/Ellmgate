import type { SubagentRun } from "@/utils/subagent-runs"

const GENERIC_SUBAGENT_ERROR_PATTERNS = [
  /^managed task tool stream failed:?$/i,
  /^Tool failed:\s*managed task tool stream failed:?$/i,
]

const SUBAGENT_ERROR_HINTS: Record<string, string> = {
  "admin console unavailable":
    "Admin Console is not reachable. Start it (e.g. cd packages/admin-console && bun run dev) and confirm the URL in your enterprise config.",
  "invalid task tool arguments":
    "The model sent malformed sub-agent task arguments. Retry the message or switch to a model that follows tool schemas more reliably.",
  "task stream ended without output":
    "The sub-agent stream closed before returning a result. Retry the task or check gateway and Admin Console logs.",
}

const SUBAGENT_ERROR_PREFIX_HINTS: Array<{ pattern: RegExp; hint: string }> = [
  {
    pattern: /^invalid task tool arguments/i,
    hint: SUBAGENT_ERROR_HINTS["invalid task tool arguments"],
  },
  {
    pattern: /^task stream (read:.*decoding response body|interrupted)/i,
    hint: "The sub-agent stream was cut off before it finished. This often happens when the gateway or Admin Console times out during a long task — retry with a shorter prompt or check server logs.",
  },
  {
    pattern: /^task stream timed out/i,
    hint: "The sub-agent task took too long and the gateway stopped waiting. Retry with a shorter prompt or split the work into smaller tasks.",
  },
]

export function humanizeSubagentErrorMessage(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "Sub-agent task failed"

  for (const pattern of GENERIC_SUBAGENT_ERROR_PATTERNS) {
    if (pattern.test(trimmed)) return "Sub-agent task failed"
  }

  const withoutToolPrefix = trimmed.replace(/^Tool failed:\s*/i, "").trim()
  for (const { pattern, hint } of SUBAGENT_ERROR_PREFIX_HINTS) {
    if (pattern.test(withoutToolPrefix)) return hint
  }
  const hint = SUBAGENT_ERROR_HINTS[withoutToolPrefix.toLowerCase()]
  if (hint) return hint

  return trimmed
}

export function subagentRunErrorMessage(run: SubagentRun): string {
  const explicit = run.errorMessage?.trim()
  if (explicit) return humanizeSubagentErrorMessage(explicit)
  const response = run.response.trim()
  if (run.status === "error" && response.length > 0) return humanizeSubagentErrorMessage(response)
  return "Sub-agent task failed"
}

export function subagentRunShowsResponseBody(run: SubagentRun): boolean {
  const response = run.response.trim()
  if (response.length === 0) return false
  if (run.status !== "error") return true
  return response !== subagentRunErrorMessage(run)
}
