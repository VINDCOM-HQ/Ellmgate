import { describe, expect, test } from "bun:test"
import { landingAfterRemoval, neighbourOf, rootSessionsOnly, subtreeIds, withoutSubtree } from "./session-tree"

const forest = [
  { id: "a" },
  { id: "b", parentId: "a" },
  { id: "c", parentId: "b" },
  { id: "d" },
  { id: "e", parentId: "d" },
]

describe("subtreeIds", () => {
  test("collects every descendant of the root", () => {
    expect([...subtreeIds(forest, "a")].sort()).toEqual(["a", "b", "c"])
  })

  test("returns only the root when it has no children", () => {
    expect([...subtreeIds(forest, "c")]).toEqual(["c"])
  })

  test("survives cycles", () => {
    const looped = [
      { id: "x", parentId: "y" },
      { id: "y", parentId: "x" },
    ]
    expect([...subtreeIds(looped, "x")].sort()).toEqual(["x", "y"])
  })
})

describe("withoutSubtree", () => {
  test("drops the root and its descendants without touching siblings", () => {
    expect(withoutSubtree(forest, "a").map((node) => node.id)).toEqual(["d", "e"])
  })

  test("does not mutate the input", () => {
    const copy = [...forest]
    withoutSubtree(forest, "d")
    expect(forest).toEqual(copy)
  })
})

describe("neighbourOf", () => {
  const list = [{ id: "1" }, { id: "2" }, { id: "3" }]

  test("prefers the following item", () => {
    expect(neighbourOf(list, "2")?.id).toBe("3")
  })

  test("falls back to the preceding item at the end", () => {
    expect(neighbourOf(list, "3")?.id).toBe("2")
  })

  test("is undefined for unknown ids or singletons", () => {
    expect(neighbourOf(list, "9")).toBeUndefined()
    expect(neighbourOf([{ id: "1" }], "1")).toBeUndefined()
  })
})

describe("rootSessionsOnly", () => {
  test("excludes children and archived sessions", () => {
    const list = [
      { id: "a" },
      { id: "b", parentId: "a" },
      { id: "c", archivedAt: "1970-01-01T00:00:00.005Z" },
      { id: "d" },
    ]
    expect(rootSessionsOnly(list).map((item) => item.id)).toEqual(["a", "d"])
  })
})

describe("landingAfterRemoval", () => {
  test("goes to the parent first", () => {
    expect(landingAfterRemoval({ directory: "abc", parentId: "p", neighbourID: "n" })).toBe("/abc/session/p")
  })

  test("goes to the neighbour without a parent", () => {
    expect(landingAfterRemoval({ directory: "abc", neighbourID: "n" })).toBe("/abc/session/n")
  })

  test("falls back to the new session route", () => {
    expect(landingAfterRemoval({ directory: "abc" })).toBe("/abc/session")
  })
})
