import { describe, expect, it } from "bun:test"
import type { IssuedTokens } from "../webui/sign-in"
import { held, OWNER_TOKEN_MARGIN_MS, type OwnerClient, OwnerTokens, stillUsable, tokenExpiry } from "./owner-tokens"
import { type EngineIdentity, ownerIdentity, signInEngineAs } from "./stack"

const HOUR_MS = 3_600_000

function jwt(expSeconds: number, jti: number = 0): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return [part({ alg: "EdDSA" }), part({ sub: "owner", exp: expSeconds, jti }), "signature"].join(".")
}

type Fake = {
  readonly tokens: OwnerTokens
  readonly calls: string[]
  readonly clock: { now: number }
  readonly refuseRefresh: { value: boolean }
}

function fake(lifetimeMs: number = HOUR_MS): Fake {
  const clock = { now: Date.parse("2027-01-15T08:00:00.000Z") }
  const calls: string[] = []
  const refuseRefresh = { value: false }
  let serial = 0
  const issue = (client: OwnerClient, how: string): IssuedTokens => {
    serial += 1
    calls.push(`${how}:${client}`)
    return {
      accessToken: jwt(Math.floor((clock.now + lifetimeMs) / 1000), serial),
      refreshToken: `refresh-${serial}`,
      expiresInSeconds: lifetimeMs / 1000,
    }
  }
  const tokens = new OwnerTokens({
    now: () => clock.now,
    signIn: async (client) => issue(client, "password"),
    refresh: async (client, refreshToken) => {
      calls.push(`using:${refreshToken}`)
      return refuseRefresh.value ? null : issue(client, "refresh")
    },
  })
  return { tokens, calls, clock, refuseRefresh }
}

describe("owner credential reuse", () => {
  it("signs the owner in with a password once and reuses the token until it nears expiry on the stack clock", async () => {
    const { tokens, calls, clock } = fake()
    const first = await tokens.token("webui")
    clock.now += HOUR_MS - OWNER_TOKEN_MARGIN_MS - 1000
    expect(await tokens.token("webui")).toBe(first)
    expect(calls).toEqual(["password:webui"])
    expect(tokens.use).toEqual({ signIns: 1, refreshes: 0, reuses: 1 })
  })

  it("renews a token near expiry through the refresh grant instead of another password sign-in", async () => {
    const { tokens, calls, clock } = fake()
    const first = await tokens.token("engine")
    clock.now += HOUR_MS - OWNER_TOKEN_MARGIN_MS + 1
    const second = await tokens.token("engine")
    expect(second).not.toBe(first)
    expect(calls).toEqual(["password:engine", "using:refresh-1", "refresh:engine"])
    clock.now += HOUR_MS
    await tokens.token("engine")
    expect(calls.slice(3)).toEqual(["using:refresh-2", "refresh:engine"])
  })

  it("falls back to a password sign-in only when the console refuses the refresh", async () => {
    const { tokens, calls, clock, refuseRefresh } = fake()
    await tokens.token("engine")
    refuseRefresh.value = true
    clock.now += 2 * HOUR_MS
    await tokens.token("engine")
    expect(calls).toEqual(["password:engine", "using:refresh-1", "password:engine"])
  })

  it("keeps the WebUI and engine clients apart, since each token is issued to its own client", async () => {
    const { tokens, calls } = fake()
    await tokens.token("webui")
    await tokens.token("engine")
    await tokens.token("webui")
    expect(calls).toEqual(["password:webui", "password:engine"])
  })

  it("shares one sign-in between concurrent callers", async () => {
    const { tokens, calls } = fake()
    const [a, b] = await Promise.all([tokens.token("webui"), tokens.token("webui")])
    expect(a).toBe(b)
    expect(calls).toEqual(["password:webui"])
  })

  it("renews after the clock moves past expiry and signs in again after forget", async () => {
    const { tokens, calls, clock } = fake()
    await tokens.token("webui")
    clock.now += 400 * 24 * HOUR_MS
    await tokens.token("webui")
    tokens.forget("webui")
    await tokens.token("webui")
    expect(calls).toEqual(["password:webui", "using:refresh-1", "refresh:webui", "password:webui"])
  })

  it("lists the tokens it holds so reports can scrub them", async () => {
    const { tokens } = fake()
    const access = await tokens.token("webui")
    expect(tokens.secrets()).toEqual([access, "refresh-1"])
  })
})

describe("token expiry", () => {
  it("reads exp from the access token, then expires_in, then treats the token as already expiring", () => {
    expect(tokenExpiry(jwt(1_800_000_000))).toBe(1_800_000_000_000)
    expect(tokenExpiry("opaque")).toBeNull()
    expect(tokenExpiry("a.bm90IGpzb24.c")).toBeNull()
    const issuedAt = 1_000_000
    expect(held({ accessToken: "opaque", refreshToken: null, expiresInSeconds: 60 }, issuedAt).expiresAtMs).toBe(
      issuedAt + 60_000,
    )
    expect(held({ accessToken: "opaque", refreshToken: null, expiresInSeconds: null }, issuedAt).expiresAtMs).toBe(
      issuedAt,
    )
    expect(stillUsable(undefined, 0)).toBe(false)
    expect(stillUsable({ accessToken: "a", refreshToken: null, expiresAtMs: OWNER_TOKEN_MARGIN_MS + 1 }, 0)).toBe(true)
  })
})

describe("signing the owner's engine in", () => {
  it("reuses the held token and renews it through the refresh grant when the engine refuses it", async () => {
    const { tokens, calls } = fake()
    const presented: string[] = []
    const identity = ownerIdentity({ ownerTokens: tokens })
    await tokens.token("engine")
    await signInEngineAs({ url: "", password: "", workspace: "" }, identity, async (_caller, bearer) => {
      presented.push(bearer)
      if (presented.length === 1) throw new Error("the engine refused the sign-in (401)")
    })
    expect(presented).toHaveLength(2)
    expect(presented[0]).not.toBe(presented[1])
    expect(calls).toEqual(["password:engine", "using:refresh-1", "refresh:engine"])
  })

  it("signs in with the password only after the engine refuses both the held and the refreshed token", async () => {
    const { tokens, calls } = fake()
    const presented: string[] = []
    await tokens.token("engine")
    await signInEngineAs(
      { url: "", password: "", workspace: "" },
      ownerIdentity({ ownerTokens: tokens }),
      async (_c, bearer) => {
        presented.push(bearer)
        if (presented.length < 3) throw new Error("the engine wants a fresh interactive sign-in")
      },
    )
    expect(new Set(presented).size).toBe(3)
    expect(calls).toEqual(["password:engine", "using:refresh-1", "refresh:engine", "password:engine"])
  })

  it("goes straight to a password sign-in when the console refuses the refresh grant", async () => {
    const { tokens, calls, refuseRefresh } = fake()
    await tokens.token("engine")
    refuseRefresh.value = true
    const presented: string[] = []
    await signInEngineAs(
      { url: "", password: "", workspace: "" },
      ownerIdentity({ ownerTokens: tokens }),
      async (_c, bearer) => {
        presented.push(bearer)
        if (presented.length === 1) throw new Error("refused")
      },
    )
    expect(presented).toHaveLength(2)
    expect(calls).toEqual(["password:engine", "using:refresh-1", "password:engine"])
  })

  it("stops at once when the console's sign-in rate limit refused a sign-in", async () => {
    const { SignInLimitError } = await import("./sign-in-limit")
    const { tokens } = fake()
    await tokens.token("engine")
    let attempts = 0
    await expect(
      signInEngineAs({ url: "", password: "", workspace: "" }, ownerIdentity({ ownerTokens: tokens }), async () => {
        attempts += 1
        throw new SignInLimitError("limited")
      }),
    ).rejects.toThrow("limited")
    expect(attempts).toBe(1)
  })

  it("does not retry a principal's sign-in, whose token the case owns", async () => {
    const identity: EngineIdentity = { name: "member", bearer: async () => "principal-token" }
    let attempts = 0
    await expect(
      signInEngineAs({ url: "", password: "", workspace: "" }, identity, async () => {
        attempts += 1
        throw new Error("refused")
      }),
    ).rejects.toThrow("refused")
    expect(attempts).toBe(1)
  })
})

describe("the owner's WebUI caller", () => {
  it("keeps the caller and its device key while the token is reused, and starts a new one for a new token", async () => {
    const { ownerWebuiCaller } = await import("../runner/runner")
    const { freshState } = await import("./state")
    const stack = { state: freshState({}) }
    const first = ownerWebuiCaller(null, "token-a", stack)
    expect(ownerWebuiCaller(first, "token-a", stack)).toBe(first)
    const next = ownerWebuiCaller(first, "token-b", stack)
    expect(next.accessToken).toBe("token-b")
    expect(next.deviceKey).not.toBe(first.deviceKey)
  })
})

describe("a refresh reply without a new refresh token", () => {
  it("keeps the refresh token it already holds", async () => {
    const clock = { now: 0 }
    const calls: string[] = []
    const tokens = new OwnerTokens({
      now: () => clock.now,
      signIn: async () => {
        calls.push("password")
        return { accessToken: jwt(3600, 1), refreshToken: "refresh-kept", expiresInSeconds: 3600 }
      },
      refresh: async (_client, refreshToken) => {
        calls.push(`refresh:${refreshToken}`)
        return { accessToken: jwt(Math.floor(clock.now / 1000) + 3600, 2), refreshToken: null, expiresInSeconds: 3600 }
      },
    })
    await tokens.token("engine")
    clock.now += HOUR_MS
    await tokens.token("engine")
    clock.now += HOUR_MS
    await tokens.token("engine")
    expect(calls).toEqual(["password", "refresh:refresh-kept", "refresh:refresh-kept"])
  })
})

describe("owner tokens kept across runs", () => {
  it("starts from tokens an earlier run kept, reports every change and forgets on request", async () => {
    const clock = { now: Date.parse("2027-01-15T08:00:00.000Z") }
    const calls: string[] = []
    const changes: [OwnerClient, string | null][] = []
    const kept = {
      accessToken: jwt(Math.floor(clock.now / 1000) + 3600, 7),
      refreshToken: "kept",
      expiresAtMs: clock.now + HOUR_MS,
    }
    const tokens = new OwnerTokens({
      now: () => clock.now,
      signIn: async () => {
        calls.push("password")
        return { accessToken: jwt(Math.floor(clock.now / 1000) + 3600, 8), refreshToken: "new", expiresInSeconds: 3600 }
      },
      refresh: async () => {
        calls.push("refresh")
        return null
      },
      initial: { engine: kept },
      onChange: (client, token) => changes.push([client, token?.refreshToken ?? null]),
    })
    expect(await tokens.token("engine")).toBe(kept.accessToken)
    expect(calls).toEqual([])
    await tokens.token("webui")
    tokens.forget("engine")
    expect(changes).toEqual([
      ["webui", "new"],
      ["engine", null],
    ])
    expect(await tokens.refreshed("engine")).toBeNull()
  })
})
