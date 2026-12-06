import { describe, expect, test } from "bun:test"
import { isQuotaError, writeWithEviction } from "./stored-state-quota"

class QuotaStore {
  readonly items = new Map<string, string>()
  constructor(private readonly capacity: number) {}

  get length() {
    return this.items.size
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null
  }
  getItem(name: string) {
    return this.items.get(name) ?? null
  }
  removeItem(name: string) {
    this.items.delete(name)
  }
  setItem(name: string, value: string) {
    const others = [...this.items].filter(([key]) => key !== name)
    const used = others.reduce((sum, [, stored]) => sum + stored.length, 0)
    if (used + value.length > this.capacity) throw new DOMException("full", "QuotaExceededError")
    this.items.set(name, value)
  }
}

describe("isQuotaError", () => {
  test("recognises DOMException quota failures", () => {
    expect(isQuotaError(new DOMException("x", "QuotaExceededError"))).toBe(true)
    expect(isQuotaError(new DOMException("x", "NS_ERROR_DOM_QUOTA_REACHED"))).toBe(true)
    expect(isQuotaError(new DOMException("quota", "SyntaxError"))).toBe(false)
  })

  test("recognises quota-shaped plain errors", () => {
    expect(isQuotaError({ name: "StorageQuotaThing" })).toBe(true)
    expect(isQuotaError({ code: 22 })).toBe(true)
    expect(isQuotaError({ code: 1014 })).toBe(true)
    expect(isQuotaError(new Error("Quota exceeded for origin"))).toBe(true)
  })

  test("rejects unrelated values", () => {
    expect(isQuotaError(new Error("boom"))).toBe(false)
    expect(isQuotaError("quota")).toBe(false)
    expect(isQuotaError(null)).toBe(false)
  })
})

describe("writeWithEviction", () => {
  test("writes directly when there is room", () => {
    const store = new QuotaStore(100)
    expect(writeWithEviction(store, "ellmgate.a", "value", "ellmgate.")).toBe(true)
    expect(store.getItem("ellmgate.a")).toBe("value")
  })

  test("evicts the largest owned keys first until the write fits", () => {
    const store = new QuotaStore(10)
    store.setItem("ellmgate.small", "aa")
    store.setItem("ellmgate.big", "bbbbbb")
    store.setItem("foreign", "c")
    const evicted: string[] = []
    expect(writeWithEviction(store, "ellmgate.new", "dddddd", "ellmgate.", (name) => evicted.push(name))).toBe(true)
    expect(evicted).toEqual(["ellmgate.big"])
    expect(store.getItem("ellmgate.small")).toBe("aa")
    expect(store.getItem("foreign")).toBe("c")
  })

  test("reports failure when nothing owned can make room", () => {
    const store = new QuotaStore(4)
    store.setItem("foreign", "1234")
    expect(writeWithEviction(store, "ellmgate.k", "zz", "ellmgate.")).toBe(false)
    expect(store.getItem("foreign")).toBe("1234")
  })

  test("rethrows non-quota failures", () => {
    const broken = {
      length: 0,
      key: () => null,
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error("denied")
      },
    }
    expect(() => writeWithEviction(broken, "k", "v", "ellmgate.")).toThrow("denied")
  })
})
