import fuzzysort from "fuzzysort"

export type ListSection<T> = { heading: string; entries: [T, ...T[]] }

export type ListShaping<T> = {
  readonly groupOf?: (item: T) => string
  readonly order?: (a: T, b: T) => number
  readonly orderGroups?: (a: { heading: string; entries: T[] }, b: { heading: string; entries: T[] }) => number
}

function isStringList(items: readonly unknown[]): items is readonly string[] {
  return items.every((item) => typeof item === "string")
}

export function matchItems<T>(items: readonly T[], query: string, filterKeys?: readonly string[] | false): T[] {
  const needle = query.toLowerCase()
  if (!needle || filterKeys === false) return [...items]
  if (filterKeys) return fuzzysort.go(needle, items, { keys: [...filterKeys] }).map((hit) => hit.obj)
  if (!isStringList(items)) return []
  const byText = new Map<string, T>()
  for (const item of items) if (typeof item === "string" && !byText.has(item)) byText.set(item, item)
  return fuzzysort
    .go(needle, [...byText.keys()])
    .map((hit) => byText.get(hit.target))
    .filter((item): item is T => item !== undefined)
}

export function toSections<T>(items: readonly T[], options: ListShaping<T>): ListSection<T>[] {
  const byHeading = new Map<string, [T, ...T[]]>()
  for (const item of items) {
    const heading = options.groupOf ? options.groupOf(item) : ""
    const bucket = byHeading.get(heading)
    if (bucket) bucket.push(item)
    else byHeading.set(heading, [item])
  }
  const sections = [...byHeading].map(([heading, members]): ListSection<T> => {
    if (!options.order) return { heading, entries: members }
    const [first, ...rest] = [...members].sort(options.order)
    return { heading, entries: [first ?? members[0], ...rest] }
  })
  return options.orderGroups ? [...sections].sort(options.orderGroups) : sections
}

export function scrollOffsetFor(
  viewport: {
    readonly top: number
    readonly height: number
    readonly scrollTop: number
    readonly scrollHeight: number
  },
  target: { readonly top: number; readonly height: number },
  mode: "center" | "nearest",
): number {
  const start = target.top - viewport.top + viewport.scrollTop
  const end = start + target.height
  const visibleEnd = viewport.scrollTop + viewport.height
  const wanted =
    mode === "center"
      ? start - (viewport.height - target.height) / 2
      : start < viewport.scrollTop
        ? start
        : end > visibleEnd
          ? end - viewport.height
          : viewport.scrollTop
  const limit = Math.max(0, viewport.scrollHeight - viewport.height)
  return Math.min(Math.max(wanted, 0), limit)
}

type KeyChord = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">
type Arrow = "ArrowDown" | "ArrowUp"

const CHORD_ARROWS: Readonly<Record<string, Arrow>> = { n: "ArrowDown", p: "ArrowUp" }

export function isSubmitKey(event: Pick<KeyboardEvent, "key" | "isComposing">): boolean {
  return event.key === "Enter" && !event.isComposing
}

export function hasCommandModifier(event: KeyChord): boolean {
  return event.ctrlKey || event.altKey || event.metaKey
}

export function chordArrow(event: KeyChord): Arrow | undefined {
  const ctrlOnly = event.ctrlKey && !(event.metaKey || event.altKey || event.shiftKey)
  return ctrlOnly ? CHORD_ARROWS[event.key] : undefined
}

export function movesSelection(event: KeyChord): boolean {
  return event.key === "ArrowDown" || event.key === "ArrowUp" || chordArrow(event) !== undefined
}
