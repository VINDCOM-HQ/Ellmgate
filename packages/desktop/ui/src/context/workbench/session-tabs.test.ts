import { describe, expect, test } from "bun:test"
import { visibleTabs, withActiveTab, withTabClosed, withTabList, withTabMoved, withTabOpened } from "./session-tabs"

describe("session tab transitions", () => {
  test("hides the review tab from the visible list", () => {
    expect(visibleTabs({ all: ["a", "review", "b"] })).toEqual(["a", "b"])
  })

  test("sets the active tab while keeping the list", () => {
    expect(withActiveTab(undefined, "a")).toEqual({ all: [], active: "a" })
    expect(withActiveTab({ all: ["x"], active: "x" }, undefined)).toEqual({ all: ["x"], active: undefined })
  })

  test("replaces the list without the review tab and keeps the active tab", () => {
    expect(withTabList({ all: [], active: "b" }, ["a", "review", "b"])).toEqual({ all: ["a", "b"], active: "b" })
    expect(withTabList(undefined, ["a"])).toEqual({ all: ["a"], active: undefined })
  })

  test("opens review without adding it to the list", () => {
    expect(withTabOpened({ all: ["a"] }, "review")).toEqual({ all: ["a"], active: "review" })
    expect(withTabOpened(undefined, "review")).toEqual({ all: [], active: "review" })
  })

  test("pins the context tab to the front", () => {
    expect(withTabOpened({ all: ["a", "context", "b"] }, "context")).toEqual({
      all: ["context", "a", "b"],
      active: "context",
    })
  })

  test("appends unknown tabs and activates known ones", () => {
    expect(withTabOpened({ all: ["a"] }, "b")).toEqual({ all: ["a", "b"], active: "b" })
    expect(withTabOpened({ all: ["a", "b"], active: "b" }, "a")).toEqual({ all: ["a", "b"], active: "a" })
    expect(withTabOpened(undefined, "a")).toEqual({ all: ["a"], active: "a" })
  })

  test("closing a tab with no entry changes nothing", () => {
    expect(withTabClosed(undefined, "a")).toBeUndefined()
  })

  test("closing review only matters when it is active", () => {
    expect(withTabClosed({ all: ["a"], active: "a" }, "review")).toBeUndefined()
    expect(withTabClosed({ all: ["a", "b"], active: "review" }, "review")).toEqual({ all: ["a", "b"], active: "a" })
  })

  test("closing an inactive tab keeps the active one", () => {
    expect(withTabClosed({ all: ["a", "b"], active: "a" }, "b")).toEqual({ all: ["a"], active: "a" })
  })

  test("closing the active tab moves to the left neighbour, then the right", () => {
    expect(withTabClosed({ all: ["a", "b", "c"], active: "b" }, "b")).toEqual({ all: ["a", "c"], active: "a" })
    expect(withTabClosed({ all: ["a", "b"], active: "a" }, "a")).toEqual({ all: ["b"], active: "b" })
    expect(withTabClosed({ all: ["a"], active: "a" }, "a")).toEqual({ all: [], active: undefined })
  })

  test("moves a tab to a new index", () => {
    expect(withTabMoved({ all: ["a", "b", "c"], active: "a" }, "a", 2)).toEqual({ all: ["b", "c", "a"], active: "a" })
    expect(withTabMoved({ all: ["a", "b", "c"] }, "c", 0)).toEqual({ all: ["c", "a", "b"], active: undefined })
    expect(withTabMoved({ all: ["a"] }, "z", 0)).toBeUndefined()
    expect(withTabMoved(undefined, "a", 0)).toBeUndefined()
  })
})
