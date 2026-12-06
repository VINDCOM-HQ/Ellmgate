import { describe, expect, test } from "bun:test"
import { scrollTopForCaret } from "./caret-scroll"

const frame = { top: 100, scrollTop: 50, clientHeight: 200 }

describe("scrollTopForCaret", () => {
  test("ignores a caret with no height", () => {
    expect(scrollTopForCaret(frame, { top: 0, bottom: 0, height: 0 })).toBeUndefined()
  })

  test("leaves the scroll position alone when the caret is comfortably visible", () => {
    expect(scrollTopForCaret(frame, { top: 150, bottom: 170, height: 20 })).toBeUndefined()
  })

  test("scrolls up so the caret sits one margin below the top", () => {
    expect(scrollTopForCaret(frame, { top: 105, bottom: 125, height: 20 })).toBe(43)
  })

  test("never scrolls above zero", () => {
    expect(scrollTopForCaret({ ...frame, scrollTop: 0 }, { top: 90, bottom: 110, height: 20 })).toBe(0)
  })

  test("scrolls down so the caret sits one margin above the bottom", () => {
    expect(scrollTopForCaret(frame, { top: 290, bottom: 310, height: 20 })).toBe(72)
  })
})
