import { describe, it, expect, mock, beforeEach } from "bun:test"

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => null,
}))

mock.module("#lib/server/redis-rate-limit-store.ts", () => ({
  createRedisStore: () => ({
    increment: async () => 1,
    delete: async () => undefined,
  }),
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined },
}))

const {
  selectRateLimiter,
  consumePasswordGrantAttempt,
  appSignInAttempt,
  consumeChangePasswordAttempt,
  selectAddressLimiter,
  addressRateLimitKey,
  ADDRESS_MULTIPLIER,
} = await import("./rate-limiters")

describe("selectRateLimiter", () => {
  it("routes /api/oidc/token to the oauth-proxy bucket", () => {
    expect(selectRateLimiter("/api/oidc/token").name).toBe("oa")
    expect(selectRateLimiter("/api/oidc/authorize-challenge").name).toBe("au")
    expect(selectRateLimiter("/api/oidc/webui/token").name).toBe("oa")
    expect(selectRateLimiter("/api/oidc/revoke").name).toBe("oa")
  })

  it("keeps existing routing (auth, gateway, api default)", () => {
    expect(selectRateLimiter("/api/v1/browser-sessions").name).toBe("au")
    expect(selectRateLimiter("/api/v1/browser-sessions/current").name).toBe("au")
    expect(selectRateLimiter("/api/v1/browser-sessions/current/refreshes").name).toBe("au")
    expect(selectRateLimiter("/api/v1/setup").name).toBe("au")
    expect(selectRateLimiter("/api/v1/me/password").name).toBe("au")
    expect(selectRateLimiter("/api/v1/browser-sessionsx").name).toBe("api")
    expect(selectRateLimiter("/internal/v1/gateway/audit-events").name).toBe("gw")
    expect(selectRateLimiter("/internal/v1/gateway/usage-provisional-audit-events").name).toBe("gw")
    expect(selectRateLimiter("/api/v1/users").name).toBe("api")
  })
})

describe("consumePasswordGrantAttempt", () => {
  const authLimit = 10

  it("trips after the auth limit is exhausted on the per-ip bucket", async () => {
    const ip = `10.0.0.${Math.floor(Math.random() * 250) + 1}`
    let lastAllowed = true
    for (let i = 0; i < authLimit; i++) {
      lastAllowed = await consumePasswordGrantAttempt({ ip, username: `u${i}@ip-bucket.test` })
      expect(lastAllowed).toBe(true)
    }
    const overflow = await consumePasswordGrantAttempt({ ip, username: "final@ip-bucket.test" })
    expect(overflow).toBe(false)
  })

  it("trips after the auth limit is exhausted on the per-username bucket", async () => {
    const username = `victim-${Math.random().toString(36).slice(2)}@user-bucket.test`
    let lastAllowed = true
    for (let i = 0; i < authLimit; i++) {
      lastAllowed = await consumePasswordGrantAttempt({ ip: `192.168.50.${i + 1}`, username })
      expect(lastAllowed).toBe(true)
    }
    const overflow = await consumePasswordGrantAttempt({ ip: "192.168.50.200", username })
    expect(overflow).toBe(false)
  })

  it("consumes both buckets on every call (username bucket depletes even across distinct ips)", async () => {
    const username = `both-${Math.random().toString(36).slice(2)}@both.test`
    for (let i = 0; i < authLimit; i++) {
      await consumePasswordGrantAttempt({ ip: `172.16.${i}.1`, username })
    }
    const blocked = await consumePasswordGrantAttempt({ ip: "172.16.99.1", username })
    expect(blocked).toBe(false)
  })
})

describe("consumeChangePasswordAttempt", () => {
  it("uses its own address bucket, so change-password attempts never lock sign-in from the same address", async () => {
    const ip = "198.51.100.77"
    for (let i = 0; i < 10; i++) {
      await consumeChangePasswordAttempt({ ip, username: `local:changer${i}@own-bucket.test` })
    }
    expect(await consumeChangePasswordAttempt({ ip, username: "local:last@own-bucket.test" })).toBe(false)
    expect(await consumePasswordGrantAttempt({ ip, username: "signer@own-bucket.test" })).toBe(true)
  })

  it("limits guesses per account across addresses", async () => {
    const username = "local:target@per-account.test"
    for (let i = 0; i < 10; i++) {
      await consumeChangePasswordAttempt({ ip: `203.0.113.${i + 1}`, username })
    }
    expect(await consumeChangePasswordAttempt({ ip: "203.0.113.200", username })).toBe(false)
  })
})

describe("selectAddressLimiter", () => {
  const authPerAddress = 10 * ADDRESS_MULTIPLIER

  it("keys the bucket by limiter class and client address only, never by credential", () => {
    expect(addressRateLimitKey("au", "198.51.100.4")).toBe("au:ip:198.51.100.4")
  })

  it("allows a multiple of the per-principal auth limit per address, then refuses", async () => {
    const key = addressRateLimitKey("au", `198.51.100.${Math.floor(Math.random() * 250) + 1}`)
    const limiter = selectAddressLimiter("au")
    for (let index = 0; index < authPerAddress; index += 1) {
      expect(await limiter.consume(key)).toBe(true)
    }
    expect(await limiter.consume(key)).toBe(false)
    expect(await limiter.retryAfterSeconds(key)).toBeGreaterThan(0)
  })

  it("keeps addresses independent and gives each class its own address bucket", async () => {
    const spent = addressRateLimitKey("au", "203.0.113.200")
    const limiter = selectAddressLimiter("au")
    for (let index = 0; index <= authPerAddress; index += 1) await limiter.consume(spent)
    expect(await limiter.consume(addressRateLimitKey("au", "203.0.113.201"))).toBe(true)
    expect(await selectAddressLimiter("api").consume(addressRateLimitKey("api", "203.0.113.200"))).toBe(true)
  })

  it("falls back to the general API address bucket for an unknown class", () => {
    expect(selectAddressLimiter("unknown")).toBe(selectAddressLimiter("api"))
  })
})

describe("consumeSetupAttempt", () => {
  it("allows a few setup attempts per address, then refuses", async () => {
    const { consumeSetupAttempt, SETUP_ATTEMPTS_PER_WINDOW } = await import("./rate-limiters")
    const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}`
    for (let attempt = 0; attempt < SETUP_ATTEMPTS_PER_WINDOW; attempt += 1) {
      expect(await consumeSetupAttempt({ ip })).toBe(true)
    }
    expect(await consumeSetupAttempt({ ip })).toBe(false)
    expect(await consumeSetupAttempt({ ip: "203.0.113.250" })).toBe(true)
  })
})

describe("AccountLockout", () => {
  it("locks an account on the tenth failure and keeps other accounts open", async () => {
    const { AccountLockout, ACCOUNT_LOCKOUT_THRESHOLD } = await import("./rate-limiters-lockout")
    const username = `locked-${Math.random().toString(36).slice(2)}@example.test`
    for (let attempt = 1; attempt < ACCOUNT_LOCKOUT_THRESHOLD; attempt += 1) {
      expect((await AccountLockout.recordFailure(username)).locked).toBe(false)
    }
    expect((await AccountLockout.recordFailure(username)).locked).toBe(true)
    expect(await AccountLockout.isLocked(username.toUpperCase())).toBe(true)
    expect(await AccountLockout.isLocked("someone-else@example.test")).toBe(false)
  })

  it("clears failures after a successful sign-in", async () => {
    const { AccountLockout, ACCOUNT_LOCKOUT_THRESHOLD } = await import("./rate-limiters-lockout")
    const username = `cleared-${Math.random().toString(36).slice(2)}@example.test`
    for (let attempt = 1; attempt < ACCOUNT_LOCKOUT_THRESHOLD; attempt += 1)
      await AccountLockout.recordFailure(username)
    await AccountLockout.clearFailures(username)
    expect((await AccountLockout.recordFailure(username)).failures).toBe(1)
  })

  it("expires the lock after 30 minutes in the memory store", async () => {
    const { createMemoryLockoutStore, ACCOUNT_LOCKOUT_DURATION_MS } = await import("./rate-limiters-lockout")
    let now = 1_000
    const store = createMemoryLockoutStore(() => now)
    await store.set("lock:x", ACCOUNT_LOCKOUT_DURATION_MS)
    expect(await store.exists("lock:x")).toBe(true)
    now += ACCOUNT_LOCKOUT_DURATION_MS
    expect(await store.exists("lock:x")).toBe(false)
  })
})

describe("appSignInAttempt", () => {
  it("refuses the eleventh attempt with the time left in the five minute window", async () => {
    const username = "local:waiting@retry-after.test"
    for (let i = 0; i < 10; i++) {
      expect(await appSignInAttempt({ ip: `198.18.7.${i + 1}`, username })).toEqual({ allowed: true })
    }
    const refused = await appSignInAttempt({ ip: "198.18.7.200", username })
    expect(refused.allowed).toBe(false)
    const wait = refused.allowed ? 0 : refused.retryAfterSeconds
    expect(wait).toBeGreaterThan(60)
    expect(wait).toBeLessThanOrEqual(300)
  })
})
