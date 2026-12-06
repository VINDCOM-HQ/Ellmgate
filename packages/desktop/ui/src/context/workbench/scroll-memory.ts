import { createStore, produce } from "solid-js/store"

export type ScrollMark = {
  x: number
  y: number
}

type TabPositions = Record<string, ScrollMark>

type Options = {
  debounceMs?: number
  getSnapshot: (sessionKey: string) => TabPositions | undefined
  onFlush: (sessionKey: string, scroll: TabPositions) => void
}

const DEFAULT_DELAY_MS = 200

export function copyPositions(source?: TabPositions): TabPositions {
  if (!source) return {}
  return Object.fromEntries(
    Object.entries(source)
      .filter((entry): entry is [string, ScrollMark] => !!entry[1])
      .map(([tab, pos]) => [tab, { x: pos.x, y: pos.y }]),
  )
}

const samePosition = (left: ScrollMark | undefined, right: ScrollMark) => left?.x === right.x && left?.y === right.y

function createTimerBank(delay: number) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const cancel = (key: string) => {
    const handle = pending.get(key)
    if (handle !== undefined) clearTimeout(handle)
    pending.delete(key)
  }
  const arm = (key: string, run: () => void) => {
    cancel(key)
    pending.set(key, setTimeout(run, delay))
  }
  return { arm, cancel, keys: () => [...pending.keys()] }
}

export function createScrollMemory(opts: Options) {
  const [cache, setCache] = createStore<Record<string, TabPositions>>({})
  const unsaved = new Set<string>()
  const timers = createTimerBank(opts.debounceMs ?? DEFAULT_DELAY_MS)

  const seed = (sessionKey: string) => {
    if (cache[sessionKey]) return
    setCache(sessionKey, copyPositions(opts.getSnapshot(sessionKey)))
  }

  const scroll = (sessionKey: string, tab: string) => {
    seed(sessionKey)
    return cache[sessionKey]?.[tab] ?? opts.getSnapshot(sessionKey)?.[tab]
  }

  const flush = (sessionKey: string) => {
    timers.cancel(sessionKey)
    if (!unsaved.delete(sessionKey)) return
    opts.onFlush(sessionKey, copyPositions(cache[sessionKey]))
  }

  const setScroll = (sessionKey: string, tab: string, pos: ScrollMark) => {
    seed(sessionKey)
    if (samePosition(cache[sessionKey]?.[tab], pos)) return
    setCache(sessionKey, tab, { x: pos.x, y: pos.y })
    unsaved.add(sessionKey)
    timers.arm(sessionKey, () => flush(sessionKey))
  }

  const flushAll = () => [...unsaved].forEach(flush)

  const drop = (keys: string[]) => {
    if (keys.length === 0) return
    keys.forEach((key) => {
      timers.cancel(key)
      unsaved.delete(key)
    })
    setCache(
      produce((draft) => {
        keys.forEach((key) => delete draft[key])
      }),
    )
  }

  const dispose = () => drop(timers.keys())

  return { cache, drop, flush, flushAll, scroll, seed, setScroll, dispose }
}
