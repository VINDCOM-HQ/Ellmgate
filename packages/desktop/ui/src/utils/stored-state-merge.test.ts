import { describe, expect, test } from "bun:test"
import { createReviser, mergeWithDefaults, tryParseJson } from "./stored-state-merge"

describe("mergeWithDefaults", () => {
  test("falls back to defaults for undefined and keeps explicit null", () => {
    expect(mergeWithDefaults({ a: 1 }, undefined)).toEqual({ a: 1 })
    expect(mergeWithDefaults({ a: 1 }, null)).toBeNull()
  })

  test("arrays replace array defaults but not with mismatched types", () => {
    expect(mergeWithDefaults([1], [2, 3])).toEqual([2, 3])
    expect(mergeWithDefaults([1], { x: 1 })).toEqual([1])
  })

  test("records merge deeply and keep unknown stored fields", () => {
    const defaults = { theme: { mode: "dark", size: 12 }, open: true }
    const stored = { theme: { size: 14 }, extra: "kept" }
    expect(mergeWithDefaults(defaults, stored)).toEqual({
      theme: { mode: "dark", size: 14 },
      open: true,
      extra: "kept",
    })
  })

  test("a non-record stored value for a record default is ignored", () => {
    expect(mergeWithDefaults({ a: 1 }, "text")).toEqual({ a: 1 })
  })

  test("primitive defaults take the stored value", () => {
    expect(mergeWithDefaults(1, "two")).toBe("two")
  })

  test("does not mutate its inputs", () => {
    const defaults = { nested: { a: 1 } }
    mergeWithDefaults(defaults, { nested: { b: 2 } })
    expect(defaults).toEqual({ nested: { a: 1 } })
  })
})

describe("createReviser", () => {
  test("returns unparsable text unchanged", () => {
    expect(createReviser({ a: 1 })("not json")).toBe("not json")
    expect(tryParseJson("not json")).toBeUndefined()
  })

  test("merges stored values over defaults", () => {
    const revise = createReviser({ count: 0, label: "x" })
    expect(JSON.parse(revise(JSON.stringify({ count: 5 })))).toEqual({ count: 5, label: "x" })
  })
})
