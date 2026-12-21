export const OLDER_HISTORY_EDGE_PX = 240

type Role = { role: string }

export const wantsOlderHistory = (input: {
  scrollTop: number
  turnStart: number
  hasOlder: boolean
  loading: boolean
}) => input.hasOlder && !input.loading && input.turnStart <= 0 && input.scrollTop <= OLDER_HISTORY_EDGE_PX

export const userTurnsIn = (added: readonly Role[]) => added.filter((entry) => entry.role === "user").length

export function createOlderHistory(deps: {
  sessionId: () => string | undefined
  turnStart: () => number
  hasOlder: (sessionId: string) => boolean
  loading: (sessionId: string) => boolean
  load: (sessionId: string, onPrepend: (added: readonly Role[]) => void) => Promise<void>
  shiftTurnStart: (by: number) => void
  scheduleBackfill: () => void
}) {
  const fetchFor = async (sessionId: string) => {
    await deps.load(sessionId, (added) => {
      const turns = userTurnsIn(added)
      if (turns > 0) deps.shiftTurnStart(turns)
    })
    deps.scheduleBackfill()
  }

  const attempt = (scrollTop: number) => {
    const sessionId = deps.sessionId()
    if (!sessionId) return Promise.resolve()
    const wanted = wantsOlderHistory({
      scrollTop,
      turnStart: deps.turnStart(),
      hasOlder: deps.hasOlder(sessionId),
      loading: deps.loading(sessionId),
    })
    return wanted ? fetchFor(sessionId) : Promise.resolve()
  }

  return {
    loadFor: fetchFor,
    request: () => attempt(0),
    onScroll: (scrollTop: number) => attempt(scrollTop),
  }
}
