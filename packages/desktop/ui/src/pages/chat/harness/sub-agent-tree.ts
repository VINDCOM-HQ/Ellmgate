import type { EventFrame, SubAgentRun, SubAgentStatus } from "@ellmgate-ai/sdk"
import type { ChipTone } from "@ellmgate-ai/ui/feedback/chip"
import { displayName } from "./request-origin"

export const MAX_INDENT = 4

export type TreeRow = { readonly run: SubAgentRun; readonly depth: number }

export function treeRows(runs: readonly SubAgentRun[], rootId: string): TreeRow[] {
  const depths = new Map<string, number>([[rootId, -1]])
  return runs.map((run) => {
    const depth = (depths.get(run.parentId) ?? -1) + 1
    depths.set(run.sessionId, depth)
    return { run, depth: Math.min(depth, MAX_INDENT) }
  })
}

const ACTIVE: ReadonlySet<SubAgentStatus> = new Set(["queued", "running", "waiting"])

export function treeSummary(runs: readonly SubAgentRun[]) {
  return {
    total: runs.length,
    active: runs.filter((run) => ACTIVE.has(run.status)).length,
    waiting: runs.filter((run) => run.status === "waiting").length,
    failed: runs.filter((run) => run.status === "failed").length,
  }
}

const TONES: Readonly<Record<SubAgentStatus, ChipTone | undefined>> = {
  queued: undefined,
  running: "info",
  waiting: "warning",
  finished: "success",
  failed: "danger",
  stopped: undefined,
}

export const statusTone = (status: SubAgentStatus) => TONES[status]

export function scopeSummary(scope: readonly string[] | undefined) {
  const paths = (scope ?? []).map(displayName).filter((path): path is string => !!path)
  const first = paths[0]
  return first ? { first, more: paths.length - 1 } : undefined
}

function sessionsNamed(frame: EventFrame): readonly (string | undefined)[] {
  switch (frame.event) {
    case "session.opened":
      return [frame.data.session.id, frame.data.session.parentId]
    case "session.activity.changed":
      return [frame.data.activity.sessionId]
    case "approval.requested":
      return [frame.data.approval.sessionId, frame.data.approval.rootSessionId]
    case "question.requested":
      return [frame.data.question.sessionId, frame.data.question.rootSessionId]
    case "harness.trigger.ran":
      return [frame.data.sessionId, frame.data.rootSessionId]
    case "approval.resolved":
    case "question.answered":
    case "question.dismissed":
    case "session.turn.finished":
    case "improvement.progress":
      return [frame.data.sessionId]
    default:
      return []
  }
}

export function touchesTree(frame: EventFrame, rootId: string, treeIds: ReadonlySet<string>): boolean {
  return sessionsNamed(frame).some((id) => !!id && (id === rootId || treeIds.has(id)))
}

export const REFRESH_EVENTS = [
  "session.opened",
  "session.activity.changed",
  "approval.requested",
  "approval.resolved",
  "question.requested",
  "question.answered",
  "question.dismissed",
  "session.turn.finished",
  "harness.trigger.ran",
  "improvement.progress",
] as const satisfies readonly EventFrame["event"][]
