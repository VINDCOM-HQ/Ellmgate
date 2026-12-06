import { describe, expect, it } from "bun:test"
import { sidebarStateWithOpenGroups, storedSidebarScroll } from "./sidebar-persist"

const state = (value: unknown) => JSON.stringify(value)

describe("sidebarStateWithOpenGroups", () => {
  it("starts a state for this sidebar that keeps the open groups open", () => {
    expect(JSON.parse(sidebarStateWithOpenGroups(null, "abc", [0, 3]))).toEqual({
      hash: "abc",
      open: [true, null, null, true],
      scroll: 0,
    })
  })

  it("keeps the visitor's own choices and scroll position", () => {
    const stored = state({ hash: "abc", open: [false, true, null], scroll: 240 })
    expect(JSON.parse(sidebarStateWithOpenGroups(stored, "abc", [0, 2, 4]))).toEqual({
      hash: "abc",
      open: [false, true, true, null, true],
      scroll: 240,
    })
  })

  it("replaces state saved for a different sidebar", () => {
    const stored = state({ hash: "old", open: [false, false], scroll: 900 })
    expect(JSON.parse(sidebarStateWithOpenGroups(stored, "abc", [1]))).toEqual({
      hash: "abc",
      open: [null, true],
      scroll: 0,
    })
  })

  it("recovers from malformed state", () => {
    expect(JSON.parse(sidebarStateWithOpenGroups("{oops", "abc", [0]))).toEqual({ hash: "abc", open: [true], scroll: 0 })
    expect(JSON.parse(sidebarStateWithOpenGroups(state({ hash: "abc", open: "x", scroll: "y" }), "abc", [0]))).toEqual({
      hash: "abc",
      open: [true],
      scroll: 0,
    })
  })

  it("ignores indexes that are not non-negative integers", () => {
    expect(JSON.parse(sidebarStateWithOpenGroups(null, "abc", [-1, 1.5, Number.NaN, 1]))).toEqual({
      hash: "abc",
      open: [null, true],
      scroll: 0,
    })
  })
})

describe("storedSidebarScroll", () => {
  it("returns the scroll position saved for the same sidebar", () => {
    expect(storedSidebarScroll(state({ hash: "abc", open: [], scroll: 412 }), "abc")).toBe(412)
  })

  it("ignores state saved for a different sidebar", () => {
    expect(storedSidebarScroll(state({ hash: "old", open: [], scroll: 412 }), "abc")).toBeNull()
  })

  it("ignores missing, empty and malformed state", () => {
    expect(storedSidebarScroll(null, "abc")).toBeNull()
    expect(storedSidebarScroll("", "abc")).toBeNull()
    expect(storedSidebarScroll("{not json", "abc")).toBeNull()
    expect(storedSidebarScroll(state([1, 2]), "abc")).toBeNull()
    expect(storedSidebarScroll(state("abc"), "abc")).toBeNull()
  })

  it("ignores a scroll position that is not a positive finite number", () => {
    expect(storedSidebarScroll(state({ hash: "abc", scroll: 0 }), "abc")).toBeNull()
    expect(storedSidebarScroll(state({ hash: "abc", scroll: -5 }), "abc")).toBeNull()
    expect(storedSidebarScroll(state({ hash: "abc", scroll: "40" }), "abc")).toBeNull()
    expect(storedSidebarScroll(state({ hash: "abc", scroll: null }), "abc")).toBeNull()
    expect(storedSidebarScroll(state({ hash: "abc" }), "abc")).toBeNull()
  })

  it("requires a sidebar hash to compare against", () => {
    expect(storedSidebarScroll(state({ hash: "", scroll: 40 }), "")).toBeNull()
  })
})
