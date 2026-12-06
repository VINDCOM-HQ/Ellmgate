import { appendToTrail, containsPoint, decideHoverDelay, type HoverTuning, type Point } from "./hover-intent-geometry"

type HoverTargets = { el: () => HTMLElement | undefined; active: () => string | undefined }

type HoverIntentOptions = HoverTargets &
  Partial<HoverTuning> & {
    enabled: () => boolean
    max?: number
    onActivate: (id: string) => void
  }

type HoverMemory = {
  trail: readonly Point[]
  paused: Point | undefined
  hovered: string | undefined
  queued: { id: string; handle: number } | undefined
}

const blankMemory = (): HoverMemory => ({ trail: [], paused: undefined, hovered: undefined, queued: undefined })

export function createHoverIntent(props: HoverIntentOptions) {
  const tuning: HoverTuning = { delay: props.delay ?? 250, tolerance: props.tolerance ?? 80, edge: props.edge ?? 18 }
  const trailLimit = props.max ?? 4
  const memory = { current: blankMemory() }
  const update = (patch: Partial<HoverMemory>) => {
    memory.current = { ...memory.current, ...patch }
  }
  const menuRect = () => (props.enabled() ? props.el()?.getBoundingClientRect() : undefined)

  const cancel = () => {
    clearTimeout(memory.current.queued?.handle)
    update({ queued: undefined })
  }

  const reset = () => {
    cancel()
    memory.current = blankMemory()
  }

  const track = (event: MouseEvent) => {
    const rect = menuRect()
    const point = { x: event.clientX, y: event.clientY }
    if (rect && containsPoint(rect, point)) update({ trail: appendToTrail(memory.current.trail, point, trailLimit) })
  }

  const holdBeforeSwitch = () => {
    const rect = props.active() ? menuRect() : undefined
    if (!rect) return 0
    const decision = decideHoverDelay(memory.current.trail, rect, memory.current.paused, tuning)
    update({ paused: decision.paused })
    return decision.delay
  }

  const switchTo = (id: string) => {
    cancel()
    props.onActivate(id)
  }

  const fireQueued = (id: string) => {
    if (memory.current.queued?.id !== id) return
    update({ queued: undefined })
    const stillWanted = props.enabled() && !!props.active() && memory.current.hovered === id
    if (stillWanted) props.onActivate(id)
  }

  const schedule = (id: string) => {
    const shown = props.active()
    if (!id || shown === id) return
    const hold = shown ? holdBeforeSwitch() : 0
    if (hold === 0) return switchTo(id)
    cancel()
    update({ queued: { id, handle: window.setTimeout(() => fireQueued(id), hold) } })
  }

  const hoverIn = (id: string, event: MouseEvent) => {
    if (!props.enabled()) return
    update({ hovered: id })
    track(event)
    schedule(id)
  }

  const hoverOut = (id: string) => {
    if (memory.current.hovered === id) update({ hovered: undefined })
    if (memory.current.queued?.id === id) cancel()
  }

  return { move: track, enter: hoverIn, leave: hoverOut, reset }
}
