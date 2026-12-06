import { describe, expect, test } from "bun:test"
import { createBoundedCache } from "./stored-state-cache"
import { createLocalBackend } from "./stored-state-local"

const fakeStore = (overrides: Partial<Storage> = {}): Storage => {
  const items = new Map<string, string>()
  const base: Storage = {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => {
      items.set(name, value)
    },
    removeItem: (name) => {
      items.delete(name)
    },
  }
  return Object.assign(base, overrides)
}

const backendWith = (store: Storage) =>
  createLocalBackend({
    store: () => store,
    cache: createBoundedCache({ maxEntries: 50, maxBytes: 10_000 }),
    evictablePrefix: "ellmgate.",
  })

describe("createLocalBackend", () => {
  test("namespaced adapters prefix keys with the namespace", () => {
    const store = fakeStore()
    const backend = backendWith(store)
    backend.namespaced("ellmgate.global.dat").setItem("layout", "{}")
    expect(store.getItem("ellmgate.global.dat:layout")).toBe("{}")
    expect(backend.namespaced("ellmgate.global.dat").getItem("layout")).toBe("{}")
  })

  test("direct adapters use keys as-is and support removal", () => {
    const store = fakeStore()
    const backend = backendWith(store)
    backend.direct().setItem("plain", "1")
    expect(store.getItem("plain")).toBe("1")
    backend.direct().removeItem("plain")
    expect(store.getItem("plain")).toBeNull()
    expect(backend.direct().getItem("plain")).toBeNull()
  })

  test("falls back to the in-memory cache once storage throws", () => {
    const store = fakeStore()
    const backend = backendWith(store)
    backend.direct().setItem("k", "cached")
    store.getItem = () => {
      throw new Error("blocked")
    }
    expect(backend.direct().getItem("k")).toBe("cached")
    expect(backend.isDegraded()).toBe(true)
    store.getItem = () => "ignored"
    expect(backend.direct().getItem("k")).toBe("cached")
  })

  test("keeps writes in memory when storage rejects them", () => {
    const store = fakeStore({
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError")
      },
    })
    const backend = backendWith(store)
    backend.direct().setItem("k", "memory-only")
    expect(backend.isDegraded()).toBe(true)
    expect(backend.direct().getItem("k")).toBe("memory-only")
  })
})
