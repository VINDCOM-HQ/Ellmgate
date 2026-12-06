import { describe, expect, test } from "bun:test"
import { SEGMENT_COUNT, changeSegments, totalChanges } from "./change-count"

const count = (segments: string[], kind: string) => segments.filter((segment) => segment === kind).length

describe("totalChanges", () => {
  test("sums a list of changes", () => {
    expect(
      totalChanges([
        { additions: 2, deletions: 1 },
        { additions: 3, deletions: 0 },
      ]),
    ).toEqual({
      additions: 5,
      deletions: 1,
    })
  })

  test("passes a single change through", () => {
    expect(totalChanges({ additions: 4, deletions: 2 })).toEqual({ additions: 4, deletions: 2 })
  })
})

describe("changeSegments", () => {
  test("always returns the full segment count", () => {
    for (const change of [
      { additions: 0, deletions: 0 },
      { additions: 1, deletions: 0 },
      { additions: 500, deletions: 3 },
      { additions: 10_000, deletions: 10_000 },
    ]) {
      expect(changeSegments(change)).toHaveLength(SEGMENT_COUNT)
    }
  })

  test("no changes are all idle", () => {
    expect(count(changeSegments({ additions: 0, deletions: 0 }), "idle")).toBe(SEGMENT_COUNT)
  })

  test("each non-zero side gets at least one segment", () => {
    const segments = changeSegments({ additions: 1000, deletions: 1 })
    expect(count(segments, "add")).toBeGreaterThan(0)
    expect(count(segments, "delete")).toBe(1)
  })

  test("larger changes light more segments", () => {
    const small = changeSegments({ additions: 2, deletions: 0 })
    const large = changeSegments({ additions: 2000, deletions: 0 })
    expect(count(large, "add")).toBeGreaterThan(count(small, "add"))
  })

  test("additions come before deletions", () => {
    expect(changeSegments({ additions: 50, deletions: 50 }).join(",")).toMatch(/^(add,)+(delete,?)+(idle,?)*$/)
  })
})
