const sidebarStateKey = "sl-sidebar-state"
const desktopSidebarQuery = "(min-width: 50em)"
const userScrollEvents = ["wheel", "touchstart", "pointerdown", "keydown"] as const

type OpenState = boolean | null

interface SidebarState {
  readonly hash: string
  readonly open: readonly OpenState[]
  readonly scroll: number
}

function parseSidebarState(raw: string | null, hash: string): SidebarState | null {
  if (!raw || !hash) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    if (!("hash" in parsed) || parsed.hash !== hash) return null
    const open = "open" in parsed && Array.isArray(parsed.open) ? parsed.open : []
    const scroll = "scroll" in parsed ? parsed.scroll : 0
    return {
      hash,
      open: open.map((value: unknown) => (typeof value === "boolean" ? value : null)),
      scroll: typeof scroll === "number" && Number.isFinite(scroll) && scroll > 0 ? scroll : 0,
    }
  } catch {
    return null
  }
}

export function storedSidebarScroll(raw: string | null, hash: string): number | null {
  const state = parseSidebarState(raw, hash)
  return state && state.scroll > 0 ? state.scroll : null
}

export function sidebarStateWithOpenGroups(raw: string | null, hash: string, openIndexes: readonly number[]): string {
  const stored = parseSidebarState(raw, hash) ?? { hash, open: [], scroll: 0 }
  const indexes = new Set(openIndexes.filter((index) => Number.isInteger(index) && index >= 0))
  const length = Math.max(stored.open.length, ...[...indexes].map((index) => index + 1))
  const open = Array.from({ length }, (_, index) => stored.open[index] ?? (indexes.has(index) ? true : null))
  return JSON.stringify({ hash, open, scroll: stored.scroll })
}

function readSidebarState(): string | null {
  try {
    return sessionStorage.getItem(sidebarStateKey)
  } catch {
    return null
  }
}

function writeSidebarState(value: string): void {
  try {
    sessionStorage.setItem(sidebarStateKey, value)
  } catch {
    return
  }
}

function sidebarParts() {
  const scroller = document.getElementById("starlight__sidebar")
  const content = scroller?.querySelector(".sidebar-content") ?? null
  const hash = scroller?.querySelector<HTMLElement>("sl-sidebar-state-persist")?.dataset.hash ?? ""
  return { scroller, content, hash }
}

export function keepOpenGroupsOpen(): void {
  const { scroller, hash } = sidebarParts()
  if (!scroller || !hash) return
  const openIndexes = [...scroller.querySelectorAll("details")]
    .filter((details) => details.open)
    .map((details) => Number.parseInt(details.querySelector<HTMLElement>(":scope > sl-sidebar-restore")?.dataset.index ?? "", 10))
  writeSidebarState(sidebarStateWithOpenGroups(readSidebarState(), hash, openIndexes))
}

async function pageLoaded(): Promise<void> {
  if (document.readyState === "complete") return
  await new Promise<void>((resolve) => addEventListener("load", () => resolve(), { once: true }))
}

export async function holdSidebarScrollThroughFontLoad(): Promise<void> {
  if (!matchMedia(desktopSidebarQuery).matches) return
  const { scroller, content, hash } = sidebarParts()
  const target = storedSidebarScroll(readSidebarState(), hash)
  if (!scroller || !content || target === null) return

  const restore = () => {
    if (scroller.scrollTop !== target) scroller.scrollTop = target
  }
  const observer = new ResizeObserver(restore)
  const controller = new AbortController()
  const release = () => {
    observer.disconnect()
    controller.abort()
  }
  for (const type of userScrollEvents) {
    scroller.addEventListener(type, release, { once: true, passive: true, signal: controller.signal })
  }
  observer.observe(content)
  await pageLoaded()
  await document.fonts.ready
  if (controller.signal.aborted) return
  restore()
  release()
}
