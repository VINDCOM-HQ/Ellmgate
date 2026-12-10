import { describe, expect, it } from "bun:test"
import { removeLegacyPinnedKeys } from "./app-helpers"

function memoryStorage(entries: Record<string, string>): Storage {
  const store = new Map(Object.entries(entries))
  return {
    get length() {
      return store.size
    },
    key: (index) => [...store.keys()][index] ?? null,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => store.clear(),
  }
}

function keysOf(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "")
}

describe("removeLegacyPinnedKeys", () => {
  it("removes every leftover pinned-chat key and keeps the rest", () => {
    const storage = memoryStorage({
      "ellmgate:webui:pinned:alice": '["a"]',
      "ellmgate:webui:pinned:bob": '["b"]',
      "ellmgate:webui:sidebar-collapsed": "true",
      "other:pinned": "x",
    })
    removeLegacyPinnedKeys(() => storage)
    expect(keysOf(storage)).toEqual(["ellmgate:webui:sidebar-collapsed", "other:pinned"])
  })

  it("does nothing when no pinned keys are left", () => {
    const storage = memoryStorage({ "ellmgate:webui:sidebar-collapsed": "false" })
    removeLegacyPinnedKeys(() => storage)
    expect(keysOf(storage)).toEqual(["ellmgate:webui:sidebar-collapsed"])
  })

  it("never throws when storage is unavailable", () => {
    expect(() =>
      removeLegacyPinnedKeys(() => {
        throw new Error("SecurityError")
      }),
    ).not.toThrow()
  })
})
