import { createResizeObserver } from "@solid-primitives/resize-observer"
import { createEffect, createSignal, on, onCleanup } from "solid-js"

type Anchoring = "none" | "auto" | "dynamic"

export type FollowScrollOptions = {
  active(): boolean
  onDetach?(): void
  anchoring?: Anchoring
  reattachWithin?: number
}

type Metrics = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">
type Stamp = { readonly top: number; readonly at: number }

const OWN_SCROLL_WINDOW_MS = 250
const TRAIL_MS = 300
const DEFAULT_REATTACH_PX = 10

const distanceToEnd = (view: Metrics) => view.scrollHeight - view.clientHeight - view.scrollTop
const canScroll = (view: Metrics) => view.scrollHeight - view.clientHeight > 1

function anchorFor(mode: Anchoring, detached: boolean): string {
  if (mode !== "dynamic") return mode
  return detached ? "auto" : "none"
}

function createOwnScrollLog() {
  const log: { stamp?: Stamp } = {}
  return {
    record(view: HTMLElement) {
      log.stamp = { top: Math.max(0, view.scrollHeight - view.clientHeight), at: Date.now() }
    },
    explains(view: HTMLElement) {
      const stamp = log.stamp
      if (!stamp) return false
      if (Date.now() - stamp.at > OWN_SCROLL_WINDOW_MS) {
        log.stamp = undefined
        return false
      }
      return Math.abs(view.scrollTop - stamp.top) < 2
    },
  }
}

export function createFollowScroll(options: FollowScrollOptions) {
  const [viewport, setViewport] = createSignal<HTMLElement>()
  const [content, setContent] = createSignal<HTMLElement>()
  const [detached, setDetached] = createSignal(false)
  const [trailing, setTrailing] = createSignal(false)
  const own = createOwnScrollLog()
  const trail: { timer?: ReturnType<typeof setTimeout> } = {}

  const tracking = () => options.active() || trailing()
  const reattach = () => {
    if (detached()) setDetached(false)
  }

  const toEnd = (force: boolean) => {
    const view = viewport()
    if (!view) return
    if (!force && (!tracking() || detached())) return
    if (force) reattach()
    if (distanceToEnd(view) < 2) return
    own.record(view)
    view.scrollTop = view.scrollHeight
  }

  const detach = () => {
    const view = viewport()
    if (!view) return
    if (!canScroll(view)) return reattach()
    if (detached()) return
    setDetached(true)
    options.onDetach?.()
  }

  const onScroll = () => {
    const view = viewport()
    if (!view) return
    if (!canScroll(view) || distanceToEnd(view) < (options.reattachWithin ?? DEFAULT_REATTACH_PX)) return reattach()
    if (!detached() && own.explains(view)) return toEnd(false)
    detach()
  }

  const onWheelUp = (event: WheelEvent) => {
    if (event.deltaY >= 0) return
    const view = viewport()
    const nested = event.target instanceof Element ? event.target.closest("[data-scrollable]") : null
    if (view && nested && nested !== view) return
    detach()
  }

  createEffect(() => {
    const view = viewport()
    if (!view) return
    view.addEventListener("wheel", onWheelUp, { passive: true })
    onCleanup(() => view.removeEventListener("wheel", onWheelUp))
  })

  createEffect(() => {
    const view = viewport()
    if (view) view.style.overflowAnchor = anchorFor(options.anchoring ?? "dynamic", detached())
  })

  createResizeObserver(content, () => {
    const view = viewport()
    if (view && !canScroll(view)) return reattach()
    toEnd(false)
  })

  createEffect(
    on(options.active, (active) => {
      clearTimeout(trail.timer)
      setTrailing(false)
      if (active) {
        if (!detached()) toEnd(true)
        return
      }
      setTrailing(true)
      trail.timer = setTimeout(() => setTrailing(false), TRAIL_MS)
    }),
  )

  onCleanup(() => clearTimeout(trail.timer))

  return {
    bindViewport: (element: HTMLElement | undefined) => setViewport(element),
    bindContent: (element: HTMLElement | undefined) => setContent(element),
    onScroll,
    onInteract: () => {
      if (tracking()) detach()
    },
    detach,
    reattach: () => {
      reattach()
      toEnd(true)
    },
    nudgeToEnd: () => toEnd(false),
    snapToEnd: () => toEnd(true),
    detached,
  }
}

export type FollowScroll = ReturnType<typeof createFollowScroll>
