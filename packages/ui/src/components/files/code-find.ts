export const FIND_HIGHLIGHT = "ellmgate-find"
export const FIND_HIGHLIGHT_CURRENT = "ellmgate-find-current"

export function findTextRanges(root: Node, query: string): Range[] {
  const needle = query.toLocaleLowerCase()
  if (!needle) return []
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const haystack = (node.textContent ?? "").toLocaleLowerCase()
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      ranges.push(range)
    }
  }
  return ranges
}

export function wrapIndex(index: number, count: number): number {
  if (count <= 0) return 0
  return ((index % count) + count) % count
}

type HighlightApi = {
  readonly registry: { set(name: string, value: object): unknown; delete(name: string): unknown }
  readonly create: (...ranges: Range[]) => object
}

function highlightApi(): HighlightApi | undefined {
  const registry = typeof CSS === "undefined" ? undefined : CSS.highlights
  if (!registry || typeof Highlight === "undefined") return undefined
  return { registry, create: (...ranges) => new Highlight(...ranges) }
}

export function paintMatches(ranges: readonly Range[], current: number): void {
  const api = highlightApi()
  if (!api) return
  const active = ranges[current]
  api.registry.set(FIND_HIGHLIGHT, api.create(...ranges.filter((range) => range !== active)))
  if (active) api.registry.set(FIND_HIGHLIGHT_CURRENT, api.create(active))
  else api.registry.delete(FIND_HIGHLIGHT_CURRENT)
}

export function clearMatches(): void {
  const api = highlightApi()
  if (!api) return
  api.registry.delete(FIND_HIGHLIGHT)
  api.registry.delete(FIND_HIGHLIGHT_CURRENT)
}

export type FindTarget = {
  readonly element: () => HTMLElement | undefined
  readonly isOpen: () => boolean
  readonly open: () => void
  readonly close: () => void
  readonly step: (direction: 1 | -1) => void
}

const targets = new Set<FindTarget>()
let lastUsed: FindTarget | undefined
let showing: FindTarget | undefined
let listening = false

function owning(node: unknown): FindTarget | undefined {
  if (!(node instanceof Node)) return undefined
  return [...targets].find((target) => {
    const element = target.element()
    return element?.isConnected === true && element.contains(node)
  })
}

function onShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return
  const key = event.key.toLowerCase()
  if (key === "g") {
    if (!showing?.isOpen()) return
    event.preventDefault()
    event.stopPropagation()
    showing.step(event.shiftKey ? -1 : 1)
    return
  }
  if (key !== "f") return
  const target =
    (showing?.isOpen() ? showing : undefined) ??
    owning(document.activeElement) ??
    owning(event.target) ??
    lastUsed ??
    targets.values().next().value
  if (!target) return
  event.preventDefault()
  event.stopPropagation()
  target.open()
}

export function registerFindTarget(target: FindTarget): () => void {
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("keydown", onShortcut, { capture: true })
    listening = true
  }
  targets.add(target)
  return () => {
    targets.delete(target)
    if (lastUsed === target) lastUsed = undefined
    if (showing === target) {
      showing = undefined
      clearMatches()
    }
  }
}

export function markFindTargetUsed(target: FindTarget): void {
  lastUsed = target
}

export function markFindTargetShowing(target: FindTarget): void {
  if (showing && showing !== target) showing.close()
  showing = target
  lastUsed = target
}
