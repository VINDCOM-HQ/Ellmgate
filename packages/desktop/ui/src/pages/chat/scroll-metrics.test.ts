import { describe, expect, test } from "bun:test"
import { GESTURE_WINDOW_MS, gestureIsFresh, pinnedToEnd, readScrollFlags, sameFlags } from "./scroll-metrics"

describe("readScrollFlags", () => {
  test("reports no overflow for short content", () => {
    expect(readScrollFlags({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 })).toEqual({
      overflow: false,
      bottom: true,
    })
  })

  test("reports overflow away from the bottom", () => {
    expect(readScrollFlags({ scrollTop: 100, scrollHeight: 1000, clientHeight: 400 })).toEqual({
      overflow: true,
      bottom: false,
    })
  })

  test("treats a near-bottom position as the bottom", () => {
    expect(readScrollFlags({ scrollTop: 599, scrollHeight: 1000, clientHeight: 400 }).bottom).toBe(true)
  })
})

describe("scroll helpers", () => {
  test("compares flags structurally", () => {
    expect(sameFlags({ overflow: true, bottom: false }, { overflow: true, bottom: false })).toBe(true)
    expect(sameFlags({ overflow: true, bottom: false }, { overflow: true, bottom: true })).toBe(false)
  })

  test("detects when the viewport hugs the end", () => {
    expect(pinnedToEnd({ scrollTop: 595, scrollHeight: 1000, clientHeight: 400 })).toBe(true)
    expect(pinnedToEnd({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false)
  })

  test("expires gestures after the window", () => {
    expect(gestureIsFresh(1_000, 1_000 + GESTURE_WINDOW_MS - 1)).toBe(true)
    expect(gestureIsFresh(1_000, 1_000 + GESTURE_WINDOW_MS)).toBe(false)
  })
})
