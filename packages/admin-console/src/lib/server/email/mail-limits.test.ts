import { describe, expect, it } from "bun:test"
import {
  MAIL_SEND_LIMIT,
  MAIL_SHADOW_AI_LIMIT,
  MAIL_TEST_LIMIT,
  createMailLimits,
  type DebounceRedis,
} from "./mail-limits"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const OTHER_TENANT = "b0000000-0000-1000-8000-000000000002"

function fakeRedis(now: () => number): DebounceRedis & { readonly keys: () => string[] } {
  const entries = new Map<string, number>()
  return {
    keys: () => [...entries.keys()],
    set: async (key, _value, _px, ttlMs, _nx) => {
      const expiry = entries.get(key)
      if (expiry !== undefined && expiry > now()) return null
      entries.set(key, now() + ttlMs)
      return "OK"
    },
    del: async (key) => (entries.delete(key) ? 1 : 0),
  }
}

describe("mail send limits", () => {
  it("allows a burst of sends per tenant and then refuses with a wait", async () => {
    const limits = createMailLimits(null, () => 0)
    for (let sent = 0; sent < MAIL_SEND_LIMIT.maxTokens; sent += 1) {
      expect((await limits.consumeSend(TENANT)).allowed).toBe(true)
    }
    const refused = await limits.consumeSend(TENANT)
    expect(refused.allowed).toBe(false)
    expect(refused.allowed ? 0 : refused.retryAfterSeconds).toBeGreaterThan(0)
    expect((await limits.consumeSend(OTHER_TENANT)).allowed).toBe(true)
  })

  it("keeps Shadow AI alerts on their own budget so they cannot starve canary email", async () => {
    const limits = createMailLimits(null, () => 0)
    for (let sent = 0; sent < MAIL_SHADOW_AI_LIMIT.maxTokens; sent += 1) {
      expect((await limits.consumeSend(TENANT, "shadow_ai")).allowed).toBe(true)
    }
    expect((await limits.consumeSend(TENANT, "shadow_ai")).allowed).toBe(false)
    expect((await limits.consumeSend(TENANT)).allowed).toBe(true)
  })

  it("releases a claim so a failed delivery can be tried again", async () => {
    const redis = fakeRedis(() => 0)
    const limits = createMailLimits(redis, () => 0)
    expect(await limits.claim("shadow-ai-email:x", 60_000)).toBe(true)
    expect(await limits.claim("shadow-ai-email:x", 60_000)).toBe(false)
    await limits.release("shadow-ai-email:x")
    expect(await limits.claim("shadow-ai-email:x", 60_000)).toBe(true)
    const memory = createMailLimits(null, () => 0)
    expect(await memory.claim("k", 60_000)).toBe(true)
    await memory.release("k")
    expect(await memory.claim("k", 60_000)).toBe(true)
  })

  it("holds test sends to a smaller budget per administrator", async () => {
    const limits = createMailLimits(null, () => 0)
    for (let sent = 0; sent < MAIL_TEST_LIMIT.maxTokens; sent += 1) {
      expect((await limits.consumeTest(TENANT, "user-1")).allowed).toBe(true)
    }
    expect((await limits.consumeTest(TENANT, "user-1")).allowed).toBe(false)
    expect((await limits.consumeTest(TENANT, "user-2")).allowed).toBe(true)
    expect(MAIL_TEST_LIMIT.maxTokens).toBeLessThan(MAIL_SEND_LIMIT.maxTokens)
  })
})

describe("mail debounce", () => {
  it("claims a key once per window in memory", async () => {
    let now = 1_000
    const limits = createMailLimits(null, () => now)
    expect(await limits.claim("canary:t1", 60_000)).toBe(true)
    expect(await limits.claim("canary:t1", 60_000)).toBe(false)
    expect(await limits.claim("canary:t2", 60_000)).toBe(true)
    now += 60_001
    expect(await limits.claim("canary:t1", 60_000)).toBe(true)
  })

  it("claims through Redis SET NX PX when Redis is available, so replicas share the window", async () => {
    let now = 1_000
    const redis = fakeRedis(() => now)
    const first = createMailLimits(redis, () => now)
    const second = createMailLimits(redis, () => now)
    expect(await first.claim("canary:t1", 60_000)).toBe(true)
    expect(await second.claim("canary:t1", 60_000)).toBe(false)
    expect(redis.keys()).toEqual(["mail-debounce:canary:t1"])
    now += 60_001
    expect(await second.claim("canary:t1", 60_000)).toBe(true)
  })

  it("claims in memory when Redis fails, rather than sending on every trip or never", async () => {
    const broken: DebounceRedis = {
      set: async () => {
        throw new Error("redis down")
      },
    }
    const limits = createMailLimits(broken, () => 0)
    expect(await limits.claim("canary:t1", 60_000)).toBe(true)
    expect(await limits.claim("canary:t1", 60_000)).toBe(false)
  })
})
