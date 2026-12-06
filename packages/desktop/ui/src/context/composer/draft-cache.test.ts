import { describe, expect, test } from "bun:test"
import { createSessionCache } from "./draft-cache"

const tracked = (log: string[]) => (name: string) => () => ({ value: name, dispose: () => log.push(name) })

describe("prompt session cache", () => {
  test("returns the cached value on a repeat key", () => {
    const log: string[] = []
    const make = tracked(log)
    const cache = createSessionCache<string>(3)
    expect(cache.obtain("a", make("a"))).toBe("a")
    expect(cache.obtain("a", make("a2"))).toBe("a")
    expect(log).toEqual([])
  })

  test("evicts and disposes the least recently used entry over the limit", () => {
    const log: string[] = []
    const make = tracked(log)
    const cache = createSessionCache<string>(2)
    cache.obtain("a", make("a"))
    cache.obtain("b", make("b"))
    cache.obtain("a", make("a"))
    cache.obtain("c", make("c"))
    expect(log).toEqual(["b"])
    expect(cache.keys()).toEqual(["a", "c"])
  })

  test("clear disposes everything", () => {
    const log: string[] = []
    const make = tracked(log)
    const cache = createSessionCache<string>(5)
    cache.obtain("x", make("x"))
    cache.obtain("y", make("y"))
    cache.clear()
    expect(log).toEqual(["x", "y"])
    expect(cache.keys()).toEqual([])
  })
})
