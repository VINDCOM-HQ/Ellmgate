import { describe, expect, test } from "bun:test"
import type { WorkspaceFileContent } from "@ellmgate-ai/sdk"
import { approxBytes, createContentLru } from "./content-cache"

describe("approxBytes", () => {
  test("counts content, diff and patch lines as UTF-16", () => {
    const content = {
      type: "text",
      content: "abc",
      diff: "de",
      patch: { hunks: [{ lines: ["x", "yz"] }] },
    } as unknown as WorkspaceFileContent
    expect(approxBytes(content)).toBe((3 + 2 + 3) * 2)
  })
})

describe("createContentLru", () => {
  test("evicts the oldest entries beyond the entry limit", () => {
    const lru = createContentLru({ entries: 2, bytes: 1_000, ttlMs: 10_000 }, () => 0)
    const evicted: string[] = []
    lru.put("a", 1)
    lru.put("b", 1)
    lru.put("c", 1)
    lru.evict(undefined, (path) => evicted.push(path))
    expect(evicted).toEqual(["a"])
    expect(lru.size()).toBe(2)
  })

  test("keeps protected paths and stops when only they remain", () => {
    const lru = createContentLru({ entries: 0, bytes: 1_000, ttlMs: 10_000 }, () => 0)
    const evicted: string[] = []
    lru.put("keep", 5)
    lru.put("other", 5)
    lru.evict(new Set(["keep"]), (path) => evicted.push(path))
    expect(evicted).toEqual(["other"])
    expect(lru.has("keep")).toBe(true)
  })

  test("expires entries past the ttl", () => {
    const clock = { now: 0 }
    const lru = createContentLru({ entries: 10, bytes: 1_000, ttlMs: 100 }, () => clock.now)
    const evicted: string[] = []
    lru.put("old", 1)
    clock.now = 50
    lru.put("fresh", 1)
    clock.now = 120
    lru.evict(undefined, (path) => evicted.push(path))
    expect(evicted).toEqual(["old"])
  })

  test("enforces the byte budget", () => {
    const lru = createContentLru({ entries: 10, bytes: 10, ttlMs: 1_000 }, () => 0)
    const evicted: string[] = []
    lru.put("a", 6)
    lru.put("b", 6)
    lru.evict(undefined, (path) => evicted.push(path))
    expect(evicted).toEqual(["a"])
    expect(lru.totalBytes()).toBe(6)
  })
})
