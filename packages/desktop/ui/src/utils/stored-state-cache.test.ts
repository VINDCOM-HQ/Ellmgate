import { describe, expect, test } from "bun:test"
import { createBoundedCache, estimateBytes } from "./stored-state-cache"

describe("createBoundedCache", () => {
  test("stores and returns values", () => {
    const cache = createBoundedCache({ maxEntries: 4, maxBytes: 1000 })
    cache.set("a", "one")
    expect(cache.get("a")).toBe("one")
    expect(cache.get("missing")).toBeUndefined()
    expect(cache.bytes()).toBe(estimateBytes("one"))
  })

  test("evicts the least recently read entry when over the entry limit", () => {
    const cache = createBoundedCache({ maxEntries: 2, maxBytes: 1000 })
    cache.set("a", "1")
    cache.set("b", "2")
    cache.get("a")
    cache.set("c", "3")
    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("a")).toBe("1")
    expect(cache.get("c")).toBe("3")
  })

  test("evicts oldest entries when over the byte limit", () => {
    const cache = createBoundedCache({ maxEntries: 10, maxBytes: 8 })
    cache.set("a", "xx")
    cache.set("b", "yy")
    cache.set("c", "zz")
    expect(cache.get("a")).toBeUndefined()
    expect(cache.size()).toBe(2)
    expect(cache.bytes()).toBe(8)
  })

  test("refuses values larger than the byte budget and drops the old copy", () => {
    const cache = createBoundedCache({ maxEntries: 10, maxBytes: 4 })
    cache.set("a", "x")
    cache.set("a", "too large")
    expect(cache.get("a")).toBeUndefined()
    expect(cache.bytes()).toBe(0)
  })

  test("replacing a value keeps byte accounting accurate", () => {
    const cache = createBoundedCache({ maxEntries: 10, maxBytes: 100 })
    cache.set("a", "abc")
    cache.set("a", "z")
    expect(cache.bytes()).toBe(estimateBytes("z"))
    cache.delete("a")
    expect(cache.bytes()).toBe(0)
    expect(cache.size()).toBe(0)
  })
})
