import type { SubagentRun, SubagentRunStatus } from "@/utils/subagent-runs"

export const SUBAGENT_RUNS_STORAGE_PREFIX = "ellmgate:webui:subagent-runs"

export function subagentRunsStorageKey(scope: string, sessionId: string): string {
  return `${SUBAGENT_RUNS_STORAGE_PREFIX}:${scope}:${sessionId}`
}

function isRunStatus(value: unknown): value is SubagentRunStatus {
  return value === "running" || value === "done" || value === "error"
}

function parseStoredRun(value: unknown): SubagentRun | null {
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== "string" || row.id.length === 0) return null
  if (typeof row.subagentType !== "string") return null
  if (typeof row.description !== "string") return null
  if (typeof row.prompt !== "string") return null
  if (!isRunStatus(row.status)) return null
  if (typeof row.response !== "string") return null
  if (row.errorMessage !== undefined && typeof row.errorMessage !== "string") return null
  return {
    id: row.id,
    subagentType: row.subagentType,
    description: row.description,
    prompt: row.prompt,
    status: row.status,
    response: row.response,
    ...(typeof row.errorMessage === "string" ? { errorMessage: row.errorMessage } : {}),
  }
}

function normalizeRestoredRun(run: SubagentRun): SubagentRun {
  if (run.status !== "running") return run
  return { ...run, status: "done" }
}

export function readStoredSubagentRuns(scope: string, sessionId: string): SubagentRun[] {
  if (typeof sessionStorage === "undefined") return []
  try {
    const raw = sessionStorage.getItem(subagentRunsStorageKey(scope, sessionId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(parseStoredRun)
      .filter((run): run is SubagentRun => run !== null)
      .map(normalizeRestoredRun)
  } catch {
    return []
  }
}

export function writeStoredSubagentRuns(scope: string, sessionId: string, runs: SubagentRun[]): void {
  if (typeof sessionStorage === "undefined") return
  try {
    if (runs.length === 0) {
      sessionStorage.removeItem(subagentRunsStorageKey(scope, sessionId))
      return
    }
    sessionStorage.setItem(subagentRunsStorageKey(scope, sessionId), JSON.stringify(runs))
  } catch {
    return
  }
}

export function clearStoredSubagentRuns(scope: string, sessionId: string): void {
  if (typeof sessionStorage === "undefined") return
  try {
    sessionStorage.removeItem(subagentRunsStorageKey(scope, sessionId))
  } catch {
    return
  }
}
