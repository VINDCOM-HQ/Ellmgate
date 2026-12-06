import { describe, expect, test } from "bun:test"
import { flattenByTime, insertByTime } from "./notes-timeline"
import { joinScopeKey, splitScopeKey } from "../scope-key"

describe("comment timeline", () => {
  test("flattenByTime merges groups in time order", () => {
    const merged = flattenByTime({ a: [{ time: 3 }, { time: 1 }], b: [{ time: 2 }], c: undefined })
    expect(merged.map((x) => x.time)).toEqual([1, 2, 3])
  })

  test("insertByTime places after equal times and before later ones", () => {
    const list = [
      { time: 1, id: "a" },
      { time: 2, id: "b" },
      { time: 4, id: "c" },
    ]
    expect(insertByTime(list, { time: 2, id: "x" }).map((x) => x.id)).toEqual(["a", "b", "x", "c"])
    expect(insertByTime(list, { time: 9, id: "y" }).map((x) => x.id)).toEqual(["a", "b", "c", "y"])
    expect(list).toHaveLength(3)
  })
})

describe("scope keys", () => {
  test("round-trip with and without a session", () => {
    expect(splitScopeKey(joinScopeKey("/d", "s"))).toEqual({ dir: "/d", id: "s" })
    expect(splitScopeKey(joinScopeKey("/d", undefined))).toEqual({ dir: "/d", id: undefined })
  })
})
