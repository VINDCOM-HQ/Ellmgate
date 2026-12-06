export interface TrailLink {
  readonly type: "link"
  readonly label: string
  readonly isCurrent: boolean
}

export interface TrailGroup {
  readonly type: "group"
  readonly label: string
  readonly entries: readonly TrailEntry[]
}

export type TrailEntry = TrailLink | TrailGroup

export function currentTrail(entries: readonly TrailEntry[]): readonly string[] {
  for (const entry of entries) {
    if (entry.type === "link") {
      if (entry.isCurrent) return []
      continue
    }
    const inner = currentTrail(entry.entries)
    if (inner.length > 0 || containsCurrent(entry.entries)) return [entry.label, ...inner]
  }
  return []
}

function containsCurrent(entries: readonly TrailEntry[]): boolean {
  return entries.some((entry) => (entry.type === "link" ? entry.isCurrent : containsCurrent(entry.entries)))
}
