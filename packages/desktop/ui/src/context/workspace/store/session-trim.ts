import { type AgentSession, type ApprovalRequest, timestampMillis } from "@ellmgate-ai/sdk"
import { compareIds, newestFirst } from "./utils"
import { SESSION_RECENT_LIMIT, SESSION_RECENT_WINDOW } from "./types"

type TrimOptions = {
  limit: number
  permission: Record<string, ApprovalRequest[]>
  now?: number
}

export function sessionUpdatedAt(session: AgentSession) {
  return timestampMillis(session.updatedAt ?? session.createdAt)
}

export function compareSessionRecent(left: AgentSession, right: AgentSession) {
  const delta = sessionUpdatedAt(right) - sessionUpdatedAt(left)
  return delta !== 0 ? delta : compareIds(left.id, right.id)
}

function uniqueById(sessions: AgentSession[]) {
  const seen = new Map<string, AgentSession>()
  sessions.filter((session) => session?.id && !seen.has(session.id)).forEach((s) => seen.set(s.id, s))
  return [...seen.values()]
}

export function takeRecentSessions(sessions: AgentSession[], limit: number, cutoff: number) {
  if (limit <= 0) return [] as AgentSession[]
  return uniqueById(sessions)
    .filter((session) => sessionUpdatedAt(session) > cutoff)
    .sort(compareSessionRecent)
    .slice(0, limit)
}

function isLive(session: AgentSession | undefined): session is AgentSession {
  return !!session?.id && !session.archivedAt
}

export function trimSessions(input: AgentSession[], options: TrimOptions) {
  const cutoff = (options.now ?? Date.now()) - SESSION_RECENT_WINDOW
  const live = input.filter(isLive).sort(newestFirst)
  const roots = live.filter((session) => !session.parentId)
  const keepCount = Math.max(0, options.limit)
  const keptRoots = [
    ...roots.slice(0, keepCount),
    ...takeRecentSessions(roots.slice(keepCount), SESSION_RECENT_LIMIT, cutoff),
  ]
  const keptRootIds = new Set(keptRoots.map((session) => session.id))
  const keepChild = (session: AgentSession) =>
    keptRootIds.has(session.parentId ?? "") ||
    (options.permission[session.id]?.length ?? 0) > 0 ||
    sessionUpdatedAt(session) > cutoff
  const keptChildren = live.filter((session) => !!session.parentId && keepChild(session))
  return [...keptRoots, ...keptChildren].sort(newestFirst)
}
