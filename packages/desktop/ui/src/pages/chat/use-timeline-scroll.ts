import { createSignal, onCleanup } from "solid-js"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { createFollowScroll } from "@ellmgate-ai/ui/primitives/follow-scroll"
import { createScrollSpy } from "@/pages/chat/scroll-spy"
import { gestureIsFresh, pinnedToEnd, readScrollFlags, sameFlags, type ScrollFlags } from "./scroll-metrics"

export function createTimelineScroll(options: { onTurnInView: (id: string) => void }) {
  const [flags, setFlags] = createSignal<ScrollFlags>({ overflow: false, bottom: true }, { equals: sameFlags })
  const [contentNode, setContentNode] = createSignal<HTMLDivElement>()
  const [dockNode, setDockNode] = createSignal<HTMLDivElement>()
  const [dockHeight, setDockHeight] = createSignal(0)
  const follow = createFollowScroll({ active: () => true, anchoring: "dynamic" })
  const spy = createScrollSpy({ onActive: options.onTurnInView })

  let viewportNode: HTMLDivElement | undefined
  let gestureStamp = 0
  let flagFrame: number | undefined
  let flagTarget: HTMLDivElement | undefined

  const queueFlags = (el: HTMLDivElement) => {
    flagTarget = el
    if (flagFrame !== undefined) return
    flagFrame = requestAnimationFrame(() => {
      flagFrame = undefined
      const target = flagTarget
      flagTarget = undefined
      if (target) setFlags(readScrollFlags(target))
    })
  }

  const queueViewportFlags = () => {
    if (viewportNode) queueFlags(viewportNode)
  }

  const markGesture = (origin?: EventTarget | null) => {
    const root = viewportNode
    if (!root) return
    const inner = origin instanceof Element ? origin.closest("[data-scrollable]") : null
    if (inner && inner !== root) return
    gestureStamp = Date.now()
  }

  const attachViewport = (el: HTMLDivElement | undefined) => {
    viewportNode = el
    follow.bindViewport(el)
    spy.setContainer(el)
    if (el) queueFlags(el)
  }

  const attachContent = (el: HTMLDivElement) => {
    setContentNode(el)
    follow.bindContent(el)
    queueViewportFlags()
  }

  createResizeObserver(contentNode, () => {
    queueViewportFlags()
    spy.markDirty()
  })

  createResizeObserver(dockNode, ({ height }) => {
    const next = Math.ceil(height)
    if (next === dockHeight()) return
    const root = viewportNode
    const stick = root ? pinnedToEnd(root) : false
    setDockHeight(next)
    if (root && stick) requestAnimationFrame(() => root.scrollTo({ top: root.scrollHeight, behavior: "auto" }))
    queueViewportFlags()
    spy.markDirty()
  })

  onCleanup(() => {
    spy.destroy()
    if (flagFrame !== undefined) cancelAnimationFrame(flagFrame)
  })

  return {
    flags,
    dockHeight,
    follow,
    spy,
    viewport: () => viewportNode,
    attachViewport,
    attachContent,
    attachDock: (el: HTMLDivElement) => setDockNode(el),
    queueFlags,
    queueViewportFlags,
    markGesture,
    gestureActive: () => gestureIsFresh(gestureStamp, Date.now()),
  }
}
