import { describe, expect, test } from "bun:test"
import { gestureReachesTimeline, nestedScrollerFor } from "./timeline-gesture"

const sized = (el: HTMLElement, box: { scrollTop: number; scrollHeight: number; clientHeight: number }) => {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: box.scrollHeight })
  Object.defineProperty(el, "clientHeight", { configurable: true, value: box.clientHeight })
  Object.defineProperty(el, "scrollTop", { configurable: true, value: box.scrollTop })
}

const build = () => {
  const root = document.createElement("div")
  const nested = document.createElement("div")
  nested.setAttribute("data-scrollable", "")
  const leaf = document.createElement("span")
  nested.appendChild(leaf)
  root.appendChild(nested)
  return { root, nested, leaf }
}

describe("nestedScrollerFor", () => {
  test("finds a nested scroll region", () => {
    const { root, nested, leaf } = build()
    expect(nestedScrollerFor(root, leaf)).toBe(nested)
  })

  test("ignores the root itself and non-elements", () => {
    const { root } = build()
    root.setAttribute("data-scrollable", "")
    expect(nestedScrollerFor(root, root)).toBeUndefined()
    expect(nestedScrollerFor(root, null)).toBeUndefined()
  })
})

describe("gestureReachesTimeline", () => {
  test("counts gestures outside nested regions", () => {
    const { root } = build()
    expect(gestureReachesTimeline(root, root, 0)).toBe(true)
  })

  test("ignores zero deltas inside nested regions", () => {
    const { root, nested, leaf } = build()
    sized(nested, { scrollTop: 0, scrollHeight: 500, clientHeight: 200 })
    expect(gestureReachesTimeline(root, leaf, 0)).toBe(false)
  })

  test("counts gestures that overrun a nested region", () => {
    const { root, nested, leaf } = build()
    sized(nested, { scrollTop: 0, scrollHeight: 500, clientHeight: 200 })
    expect(gestureReachesTimeline(root, leaf, -10)).toBe(true)
    expect(gestureReachesTimeline(root, leaf, 10)).toBe(false)
  })
})
