export const SESSION_PANE_EVENT = "ellmgate:session-pane:open"

export const withPane = (panes: readonly string[], id: string, primary: string | undefined): readonly string[] => {
  if (id === primary || panes.includes(id)) return panes
  return [...panes, id]
}

export const withoutPane = (panes: readonly string[], id: string): readonly string[] =>
  panes.filter((pane) => pane !== id)

export const swapIntoPrimary = (
  panes: readonly string[],
  id: string,
  primary: string | undefined,
): readonly string[] => {
  const rest = withoutPane(panes, id)
  if (!primary || primary === id) return rest
  return [primary, ...rest]
}

export const paneRequestFrom = (event: Event): string | undefined => {
  if (!(event instanceof CustomEvent)) return undefined
  const detail: unknown = event.detail
  if (!detail || typeof detail !== "object" || !("sessionId" in detail)) return undefined
  const id = detail.sessionId
  return typeof id === "string" && id.length > 0 ? id : undefined
}

const PICKER_LIMIT = 50

export const paneCandidates = <T extends { id: string; parentId?: string }>(
  sessions: readonly T[],
  currentID: string | undefined,
): T[] => sessions.filter((item) => !item.parentId && item.id !== currentID).slice(0, PICKER_LIMIT)
