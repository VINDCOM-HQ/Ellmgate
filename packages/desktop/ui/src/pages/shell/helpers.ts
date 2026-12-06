import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { type AgentSession, engineRefusalOf, timestampMillis } from "@ellmgate-ai/sdk"

const RECENT_WINDOW_MS = 60 * 1000
const TRAILING_SEPARATORS = /[\\/]+$/

export const workspaceKey = (directory: string) => directory.replace(TRAILING_SEPARATORS, "")

const lastActivity = (session: AgentSession) => timestampMillis(session.updatedAt ?? session.createdAt)

const compareIds = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1)

export function sortSessions(now: number) {
  const threshold = now - RECENT_WINDOW_MS
  return (a: AgentSession, b: AgentSession) => {
    const aActivity = lastActivity(a)
    const bActivity = lastActivity(b)
    const aFresh = aActivity > threshold
    const bFresh = bActivity > threshold
    if (aFresh !== bFresh) return aFresh ? -1 : 1
    if (aFresh) return compareIds(a.id, b.id)
    return bActivity - aActivity
  }
}

export const isRootVisibleSession = (session: AgentSession, directory: string) =>
  !session.parentId && !session.archivedAt && workspaceKey(session.workspacePath) === workspaceKey(directory)

export const sortedRootSessions = (source: { session: AgentSession[]; path: { workspacePath: string } }, now: number) =>
  source.session
    .filter((session) => isRootVisibleSession(session, source.path.workspacePath))
    .toSorted(sortSessions(now))

export const childMapByParent = (sessions: AgentSession[]) =>
  sessions.reduce((byParent, session) => {
    if (!session.parentId) return byParent
    const siblings = byParent.get(session.parentId)
    if (siblings) siblings.push(session.id)
    else byParent.set(session.parentId, [session.id])
    return byParent
  }, new Map<string, string[]>())

export function getDraggableId(event: unknown): string | undefined {
  if (!event || typeof event !== "object" || !("draggable" in event)) return undefined
  const { draggable } = event as { draggable?: { id?: unknown } }
  const id = draggable?.id
  return typeof id === "string" ? id : undefined
}

export const displayName = (project: { name?: string; worktree: string }) =>
  project.name || fileNameOf(project.worktree)

export function errorMessage(err: unknown, fallback: string) {
  const refusal = engineRefusalOf(err)
  if (refusal.code !== "unexpected_reply" && refusal.message) return refusal.message
  return err instanceof Error ? err.message : fallback
}

export function syncWorkspaceOrder(local: string, dirs: string[], existing?: string[]) {
  if (!existing) return dirs
  const isSandbox = (directory: string) => directory !== local
  const kept = existing.filter((directory) => isSandbox(directory) && dirs.includes(directory))
  const added = dirs.filter((directory) => isSandbox(directory) && !existing.includes(directory))
  return [local, ...added, ...kept]
}

export function filterSessionsByTitle<T extends { title?: string }>(sessions: T[], query: string) {
  const needle = query.toLowerCase().trim()
  if (!needle) return sessions
  return sessions.filter((session) => session.title?.toLowerCase().includes(needle))
}
