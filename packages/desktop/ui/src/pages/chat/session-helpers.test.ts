import { describe, expect, test } from "bun:test"
import { formatRequestError } from "./error-message"
import { titleToCommit } from "./use-title-editor"
import { BACKFILL_STEP, earlierStart } from "./use-turn-backfill"
import { offsetWithin } from "./use-session-hash-scroll"

describe("formatRequestError", () => {
  test("prefers the server message", () => {
    expect(formatRequestError({ data: { message: "quota exceeded" } }, "fallback")).toBe("quota exceeded")
  })

  test("uses the error message next", () => {
    expect(formatRequestError(new Error("boom"), "fallback")).toBe("boom")
  })

  test("falls back for unknown shapes", () => {
    expect(formatRequestError({ data: { message: 3 } }, "fallback")).toBe("fallback")
    expect(formatRequestError("nope", "fallback")).toBe("fallback")
  })
})

describe("titleToCommit", () => {
  test("trims the draft", () => {
    expect(titleToCommit("  New name  ", "Old")).toBe("New name")
  })

  test("skips empty or unchanged titles", () => {
    expect(titleToCommit("   ", "Old")).toBeUndefined()
    expect(titleToCommit("Old ", "Old")).toBeUndefined()
  })
})

describe("earlierStart", () => {
  test("steps back one batch without going negative", () => {
    expect(earlierStart(BACKFILL_STEP * 2)).toBe(BACKFILL_STEP)
    expect(earlierStart(5)).toBe(0)
  })
})

describe("offsetWithin", () => {
  test("converts a viewport position into a scroll offset", () => {
    expect(offsetWithin(100, 250, 180)).toBe(330)
  })
})
