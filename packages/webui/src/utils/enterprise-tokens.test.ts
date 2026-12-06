import { describe, expect, it } from "bun:test"

const writes: string[] = []
const stored = new Map<string, string>([["ellmgate:enterprise:tokens", JSON.stringify({ accessToken: "stale" })]])

const storageStub = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => {
    writes.push(key)
    stored.set(key, value)
  },
  removeItem: (key: string) => {
    stored.delete(key)
  },
}

Object.defineProperty(globalThis, "sessionStorage", { value: storageStub, configurable: true, writable: true })

const tokens = await import("./enterprise-tokens")

const TOKEN_SET = {
  accessToken: "access-token-value",
  refreshToken: "refresh-token-value",
  idToken: undefined,
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
}

describe("enterprise token store", () => {
  it("never reads tokens back from Web Storage", () => {
    expect(tokens.loadTokens()).toBeNull()
  })

  it("stores, reads and clears tokens in memory only", () => {
    tokens.storeTokens(TOKEN_SET as never)
    expect(tokens.loadTokens()).toEqual(TOKEN_SET as never)
    expect(writes).toEqual([])
    expect(JSON.stringify([...stored.values()])).not.toContain("refresh-token-value")
    tokens.clearTokens()
    expect(tokens.loadTokens()).toBeNull()
  })

  it("keeps a copy, so later changes to the caller's object do not leak in", () => {
    const mutable = { ...TOKEN_SET }
    tokens.storeTokens(mutable as never)
    mutable.accessToken = "changed"
    expect(tokens.loadTokens()?.accessToken).toBe("access-token-value")
    tokens.clearTokens()
  })
})
