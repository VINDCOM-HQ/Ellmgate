export const BACKFILL_STEP = 20

export const earlierStart = (start: number) => Math.max(0, start - BACKFILL_STEP)

type IdleHandle = { cancel: () => void }

const whenIdle = (task: () => void): IdleHandle => {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(task)
    return { cancel: () => window.cancelIdleCallback?.(id) }
  }
  const id = window.setTimeout(task, 0)
  return { cancel: () => window.clearTimeout(id) }
}

const keepAnchor = (viewport: HTMLDivElement, grow: () => void) => {
  const offset = viewport.scrollTop
  const height = viewport.scrollHeight
  grow()
  requestAnimationFrame(() => {
    const added = viewport.scrollHeight - height
    if (added) viewport.scrollTop = offset + added
  })
}

export function createTurnBackfill(deps: {
  turnStart: () => number
  setTurnStart: (next: number) => void
  scroller: () => HTMLDivElement | undefined
}) {
  let pending: IdleHandle | undefined

  const cancel = () => {
    pending?.cancel()
    pending = undefined
  }

  const step = () => {
    pending = undefined
    const start = deps.turnStart()
    if (start <= 0) return
    const next = earlierStart(start)
    const viewport = deps.scroller()
    if (viewport) keepAnchor(viewport, () => deps.setTurnStart(next))
    else deps.setTurnStart(next)
    schedule()
  }

  function schedule() {
    if (pending || deps.turnStart() <= 0) return
    pending = whenIdle(step)
  }

  return { cancel, schedule }
}
