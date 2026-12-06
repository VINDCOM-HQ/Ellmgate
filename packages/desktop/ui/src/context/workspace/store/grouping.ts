import type { Workspace } from "@ellmgate-ai/sdk"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import { byId } from "./utils"

type SessionScoped = { id: string; sessionId: string }

export function groupBySession<T extends SessionScoped>(items: readonly (T | null | undefined)[]) {
  const valid = items.filter((item): item is T => !!item?.id && !!item.sessionId)
  const sessions = [...new Set(valid.map((item) => item.sessionId))]
  return Object.fromEntries(
    sessions.map((sessionId) => [sessionId, valid.filter((item) => item.sessionId === sessionId).sort(byId)]),
  ) as Record<string, T[]>
}

export function staleSessionKeys(current: Record<string, unknown>, incoming: Record<string, unknown>) {
  return Object.keys(current).filter((sessionId) => !(sessionId in incoming))
}

const TEST_WORKTREE_MARKER = "ellmgate-test"

export function visibleProjects(projects: readonly (Workspace | null | undefined)[]) {
  return projects
    .filter((project): project is Workspace => !!project?.id)
    .filter((project) => !!project.worktreePath && !project.worktreePath.includes(TEST_WORKTREE_MARKER))
    .sort(byId)
}

export function summariseFailures(reasons: readonly unknown[], fallback: string) {
  if (reasons.length === 0) return undefined
  const [first] = reasons
  const message = requestErrorMessage(first, fallback)
  const extra = reasons.length - 1
  return extra > 0 ? `${message} (+${extra} more)` : message
}
