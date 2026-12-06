import { describe, expect, test } from "bun:test"
import { overflowKeys } from "./view-cache"
import { joinScopeKey, splitScopeKey } from "../scope-key"
import { orientSelection, selectionFromLines } from "./types"

describe("view cache keys", () => {
  test("round-trips directory and session", () => {
    expect(splitScopeKey(joinScopeKey("/repo", "s1"))).toEqual({ dir: "/repo", id: "s1" })
    expect(splitScopeKey(joinScopeKey("/repo", undefined))).toEqual({ dir: "/repo", id: undefined })
    expect(splitScopeKey("/bare")).toEqual({ dir: "/bare", id: undefined })
  })
})

describe("overflowKeys", () => {
  test("drops the oldest keys beyond the cap while sparing the active one", () => {
    expect(overflowKeys(["a", "b", "c"], undefined, 5)).toEqual([])
    expect(overflowKeys(["a", "b", "c", "d"], undefined, 2)).toEqual(["a", "b"])
    expect(overflowKeys(["a", "b", "c", "d"], "a", 2)).toEqual(["b", "c"])
  })
})

describe("selection orientation", () => {
  test("leaves forward ranges unchanged", () => {
    const range = { start: 1, end: 4, side: "additions" as const }
    expect(orientSelection(range)).toBe(range)
  })

  test("flips reversed ranges and swaps sides", () => {
    expect(orientSelection({ start: 9, end: 2, side: "additions", endSide: "deletions" })).toEqual({
      start: 2,
      end: 9,
      side: "deletions",
      endSide: "additions",
    })
    expect(orientSelection({ start: 9, end: 2, side: "additions" })).toEqual({
      start: 2,
      end: 9,
      side: "additions",
      endSide: undefined,
    })
  })

  test("selectionFromLines orders lines", () => {
    expect(selectionFromLines({ start: 7, end: 3 })).toEqual({ startLine: 3, startChar: 0, endLine: 7, endChar: 0 })
  })
})
