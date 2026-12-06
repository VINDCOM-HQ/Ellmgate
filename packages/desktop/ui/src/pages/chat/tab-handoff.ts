export const TAB_HANDOFF_WINDOW_MS = 60_000

type TabSet = {
  all: readonly string[]
  active?: string
}

type PendingHandoff = {
  dir: string
  id: string
  at: number
}

export type HandoffPlan =
  | { action: "keep" }
  | { action: "discard" }
  | { action: "move"; tabs: string[]; active: string | undefined }

const isEmpty = (set: TabSet) => set.all.length === 0 && !set.active

export const planTabHandoff = (input: {
  pending: PendingHandoff | undefined
  now: number
  sessionId: string
  directory: string
  workspace: TabSet
  session: TabSet
}): HandoffPlan => {
  const pending = input.pending
  if (!pending) return { action: "keep" }
  if (input.now - pending.at > TAB_HANDOFF_WINDOW_MS) return { action: "discard" }
  if (pending.id !== input.sessionId) return { action: "keep" }
  if (pending.dir !== input.directory) return { action: "discard" }
  if (isEmpty(input.workspace) || !isEmpty(input.session)) return { action: "discard" }
  const tabs = [...input.workspace.all]
  const preferred = input.workspace.active
  const active = preferred && tabs.includes(preferred) ? preferred : tabs[0]
  return { action: "move", tabs, active }
}
