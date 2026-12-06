import { shouldMarkBoundaryGesture } from "@/pages/chat/message-gesture"

export const NESTED_SCROLL_SELECTOR = "[data-scrollable]"

export const nestedScrollerFor = (root: HTMLElement, origin: EventTarget | null): HTMLElement | undefined => {
  if (!(origin instanceof Element)) return undefined
  const found = origin.closest(NESTED_SCROLL_SELECTOR)
  if (!found || found === root || !(found instanceof HTMLElement)) return undefined
  return found
}

export const gestureReachesTimeline = (root: HTMLElement, origin: EventTarget | null, delta: number): boolean => {
  const nested = nestedScrollerFor(root, origin)
  if (!nested) return true
  if (!delta) return false
  return shouldMarkBoundaryGesture({
    delta,
    scrollTop: nested.scrollTop,
    scrollHeight: nested.scrollHeight,
    clientHeight: nested.clientHeight,
  })
}
