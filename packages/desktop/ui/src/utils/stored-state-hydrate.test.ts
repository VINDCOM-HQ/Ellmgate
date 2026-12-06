import { describe, expect, test } from "bun:test"
import type { SyncStorage } from "@solid-primitives/storage"
import { hydrateAsync, hydrateSync } from "./stored-state-hydrate"

const memory = (seed: Record<string, string> = {}) => {
  const items = new Map(Object.entries(seed))
  const storage: SyncStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value)
    },
    removeItem: (key) => {
      items.delete(key)
    },
  }
  return { storage, items }
}

const upper = (raw: string) => raw.toUpperCase()

describe("hydrateSync", () => {
  test("revises the current value and writes back changes", () => {
    const current = memory({ k: "abc" })
    expect(hydrateSync({ current: current.storage, key: "k", revise: upper })).toBe("ABC")
    expect(current.items.get("k")).toBe("ABC")
  })

  test("returns null when nothing is stored", () => {
    expect(hydrateSync({ current: memory().storage, key: "k", revise: upper })).toBeNull()
  })
})

describe("hydrateAsync", () => {
  test("handles a missing storage", async () => {
    expect(await hydrateAsync({ current: undefined, key: "k", revise: upper })).toBeNull()
  })

  test("revises the current value and writes back changes", async () => {
    const current = memory({ k: "abc" })
    expect(await hydrateAsync({ current: current.storage, key: "k", revise: upper })).toBe("ABC")
    expect(current.items.get("k")).toBe("ABC")
  })

  test("returns null when nothing is stored", async () => {
    expect(await hydrateAsync({ current: memory().storage, key: "k", revise: upper })).toBeNull()
  })
})
