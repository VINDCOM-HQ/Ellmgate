import { describe, expect, test } from "bun:test"
import { createRenderCache } from "./render-cache"

describe("createRenderCache", () => {
  test("returns html only for a matching fingerprint", () => {
    const cache = createRenderCache(4)
    cache.remember("a", { fingerprint: "1", html: "<p>a</p>" })
    expect(cache.recall("a", "1")).toBe("<p>a</p>")
    expect(cache.recall("a", "2")).toBeUndefined()
  })

  test("evicts the least recently used entry", () => {
    const cache = createRenderCache(2)
    cache.remember("a", { fingerprint: "1", html: "a" })
    cache.remember("b", { fingerprint: "1", html: "b" })
    cache.recall("a", "1")
    cache.remember("c", { fingerprint: "1", html: "c" })
    expect(cache.recall("b", "1")).toBeUndefined()
    expect(cache.recall("a", "1")).toBe("a")
    expect(cache.size()).toBe(2)
  })
})
