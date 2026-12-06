export type SessionTabs = {
  active?: string
  all: string[]
}

export const REVIEW_TAB = "review"
export const CONTEXT_TAB = "context"

const EMPTY: SessionTabs = { all: [] }

const without = (tabs: readonly string[], tab: string) => tabs.filter((entry) => entry !== tab)

export const visibleTabs = (tabs: SessionTabs) => without(tabs.all, REVIEW_TAB)

export function withActiveTab(current: SessionTabs | undefined, tab: string | undefined): SessionTabs {
  return { all: current?.all ?? [], active: tab }
}

export function withTabList(current: SessionTabs | undefined, all: readonly string[]): SessionTabs {
  return { all: without(all, REVIEW_TAB), active: current?.active }
}

export function withTabOpened(current: SessionTabs | undefined, tab: string): SessionTabs {
  const base = current ?? EMPTY
  if (tab === REVIEW_TAB) return { all: base.all, active: tab }
  if (tab === CONTEXT_TAB) return { all: [tab, ...without(base.all, tab)], active: tab }
  if (base.all.includes(tab)) return { all: base.all, active: tab }
  return { all: [...base.all, tab], active: tab }
}

export function withTabClosed(current: SessionTabs | undefined, tab: string): SessionTabs | undefined {
  if (!current) return undefined
  if (tab === REVIEW_TAB) {
    return current.active === tab ? { all: current.all, active: current.all[0] } : undefined
  }
  const remaining = without(current.all, tab)
  if (current.active !== tab) return { all: remaining, active: current.active }
  const at = current.all.indexOf(tab)
  const neighbour = current.all[at - 1] ?? current.all[at + 1] ?? remaining[0]
  return { all: remaining, active: neighbour }
}

export function withTabMoved(current: SessionTabs | undefined, tab: string, to: number): SessionTabs | undefined {
  if (!current) return undefined
  const from = current.all.indexOf(tab)
  if (from === -1) return undefined
  const rest = current.all.filter((_, index) => index !== from)
  return { all: [...rest.slice(0, to), tab, ...rest.slice(to)], active: current.active }
}
