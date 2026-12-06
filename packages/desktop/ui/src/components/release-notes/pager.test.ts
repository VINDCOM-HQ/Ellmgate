import { describe, expect, test } from "bun:test"
import { lastIndex, pageAt, pagerKey } from "./pager"

describe("pagerKey", () => {
  test("Escape always closes", () => {
    expect(pagerKey("Escape", 0, 1)).toEqual({ kind: "close" })
  })

  test("arrows move within bounds when paged", () => {
    expect(pagerKey("ArrowRight", 0, 3)).toEqual({ kind: "goto", index: 1 })
    expect(pagerKey("ArrowLeft", 2, 3)).toEqual({ kind: "goto", index: 1 })
    expect(pagerKey("ArrowRight", 2, 3)).toEqual({ kind: "ignore" })
    expect(pagerKey("ArrowLeft", 0, 3)).toEqual({ kind: "ignore" })
  })

  test("arrows do nothing for a single page", () => {
    expect(pagerKey("ArrowRight", 0, 1)).toEqual({ kind: "ignore" })
    expect(pagerKey("Enter", 0, 3)).toEqual({ kind: "ignore" })
  })
})

describe("pageAt", () => {
  test("clamps to the last page", () => {
    expect(pageAt(["a", "b"], 5)).toBe("b")
    expect(pageAt(["a", "b"], 0)).toBe("a")
    expect(pageAt([], 0)).toBeUndefined()
    expect(lastIndex(0)).toBe(0)
  })
})
