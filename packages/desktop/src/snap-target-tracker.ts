import type { SnapTargetBounds, SnapTargetPointer } from "./bindings"
import { physicalBounds, sameBounds, type ViewportRect } from "./snap-target-geometry"

export const SETTLE_MS = 16

type Release = () => void

export type SnapTargetPorts = Readonly<{
  place: (bounds: SnapTargetBounds | null) => Promise<unknown>
  onPointer: (handler: (pointer: SnapTargetPointer) => void) => Promise<Release>
  onScaleChanged: (handler: () => void) => Promise<Release>
  observeSize: (element: Element, handler: () => void) => Release
  onViewportResize: (handler: () => void) => Release
  scale: () => number
}>

export type Measurable = Readonly<{ getBoundingClientRect: () => ViewportRect }>

function released(listener: Promise<Release>) {
  void listener.then((release) => release()).catch(() => undefined)
}

export function createSnapTargetTracker(
  element: Measurable & Element,
  onPointer: (pointer: SnapTargetPointer) => void,
  ports: SnapTargetPorts,
): Release {
  const state: { timer: ReturnType<typeof setTimeout> | undefined; placed: SnapTargetBounds | null | undefined } = {
    timer: undefined,
    placed: undefined,
  }

  const place = async () => {
    state.timer = undefined
    const next = physicalBounds(element.getBoundingClientRect(), ports.scale())
    if (state.placed !== undefined && sameBounds(next, state.placed)) return
    try {
      await ports.place(next)
      state.placed = next
    } catch {
      state.placed = undefined
    }
  }

  const schedule = () => {
    if (state.timer === undefined) state.timer = setTimeout(() => void place(), SETTLE_MS)
  }

  const stopObserving = ports.observeSize(element, schedule)
  const stopViewport = ports.onViewportResize(schedule)
  const scaleListener = ports.onScaleChanged(schedule)
  const pointerListener = ports.onPointer(onPointer)
  schedule()

  return () => {
    clearTimeout(state.timer)
    stopObserving()
    stopViewport()
    released(scaleListener)
    released(pointerListener)
    void ports.place(null).catch(() => undefined)
  }
}
