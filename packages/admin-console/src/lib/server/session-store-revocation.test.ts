import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualEnv from "#runtime-env"
import { FakeRedis } from "./fake-redis.test-fixture"

const redis = new FakeRedis()
const state = { redisAvailable: true, epochReadFails: false, mode: "local" as "local" | "oidc" }
type CredentialState = { credentialVersion: number; tokensValidAfter: Date | null; enabled: boolean }
const credentialStates = new Map<string, CredentialState>()

mock.module("./redis", () => ({
  getCommandClient: async () => (state.redisAvailable ? redis : null),
}))
mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY: "test-encryption-key-0123456789abcdef" }),
}))
mock.module("./chat-session-cleanup", () => ({
  wipeChatForAuthSession: async () => {},
  wipeChatForUser: async () => {},
}))
mock.module("./credential-state-store", () => ({
  CredentialStateStore: {
    read: async (tenantId: string, subject: string) => {
      if (state.epochReadFails) throw new Error("database unavailable")
      return credentialStates.get(`${tenantId}:${subject}`) ?? null
    },
  },
}))

const { SessionStore } = await import("./session-store")

const TENANT = "11110000-0000-4000-8000-000000000001"
const USER = "local:member@corp.example"
const OTHER = "local:other@corp.example"
const DAY_SECONDS = 24 * 60 * 60

function current(userId: string, credentialVersion: number, enabled = true): void {
  credentialStates.set(`${TENANT}:${userId}`, { credentialVersion, tokensValidAfter: null, enabled })
}

function params(userId: string, absoluteTimeoutMs = 8 * 60 * 60 * 1000, credentialVersion = 0) {
  return {
    tenantId: TENANT,
    userId,
    email: `${userId.slice(6)}`,
    displayName: "Member",
    groups: [],
    directoryId: "local",
    idpType: "local",
    idpToken: "",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    clientIp: "203.0.113.5",
    idleTimeoutMs: 60 * 60 * 1000,
    absoluteTimeoutMs,
    credentialVersion,
  }
}

const userKey = (userId: string) => `user_sessions:${TENANT}:${userId}`

beforeEach(() => {
  redis.reset()
  credentialStates.clear()
  current(USER, 0)
  current(OTHER, 0)
  state.redisAvailable = true
  state.epochReadFails = false
  state.mode = "local"
})

describe("SessionStore.get honours the per-user credential version", () => {
  test("a session stamped with an older version is refused and destroyed, whenever it was created", async () => {
    current(USER, 1)
    const session = await SessionStore.create(params(USER, undefined, 1))
    current(USER, 2)
    expect(await SessionStore.get(session.id)).toBeNull()
    expect(redis.hasKey(`session:${session.id}`)).toBe(false)
  })

  test("a session created after the change but carrying the old version (login raced the change) is refused", async () => {
    current(USER, 2)
    const raced = await SessionStore.create(params(USER, undefined, 1))
    expect(await SessionStore.get(raced.id)).toBeNull()
  })

  test("a session stamped with the current version stays valid", async () => {
    current(USER, 2)
    const session = await SessionStore.create(params(USER, undefined, 2))
    expect((await SessionStore.get(session.id))?.credentialVersion).toBe(2)
  })

  test("another user's session is unaffected", async () => {
    const other = await SessionStore.create(params(OTHER))
    current(USER, 5)
    expect((await SessionStore.get(other.id))?.id).toBe(other.id)
  })

  test("a disabled user's session is refused and destroyed", async () => {
    const session = await SessionStore.create(params(USER))
    current(USER, 0, false)
    expect(await SessionStore.get(session.id)).toBeNull()
    expect(redis.hasKey(`session:${session.id}`)).toBe(false)
  })

  test("a local sign-in session whose user row is gone is refused", async () => {
    const session = await SessionStore.create(params(USER))
    credentialStates.delete(`${TENANT}:${USER}`)
    expect(await SessionStore.get(session.id)).toBeNull()
  })

  test("an identity-provider session whose user row is not provisioned yet is left to provisioning", async () => {
    const session = await SessionStore.create({ ...params(USER), idpType: "entra" })
    credentialStates.delete(`${TENANT}:${USER}`)
    expect((await SessionStore.get(session.id))?.id).toBe(session.id)
  })

  test("the version refuses a session even when the per-user index has already expired", async () => {
    const session = await SessionStore.create(params(USER))
    await redis.del(userKey(USER))
    expect(await SessionStore.revokeAllForUser(TENANT, USER)).toBe(0)
    current(USER, 1)
    expect(await SessionStore.get(session.id)).toBeNull()
  })

  test("a failed lookup fails closed without destroying the session", async () => {
    const session = await SessionStore.create(params(USER))
    state.epochReadFails = true
    expect(await SessionStore.get(session.id)).toBeNull()
    expect(redis.hasKey(`session:${session.id}`)).toBe(true)
  })
})

describe("SessionStore keeps the per-user index alive as long as its sessions", () => {
  test("touching a session extends the index TTL with GT so the index never expires first", async () => {
    const session = await SessionStore.create(params(USER, 720 * 60 * 60 * 1000))
    await SessionStore.touch(session.id)
    const indexCalls = redis.expireCalls.filter((call) => call.key === userKey(USER))
    expect(indexCalls.some((call) => call.mode === "GT" && call.seconds === DAY_SECONDS)).toBe(true)
  })

  test("every rewrite of a session also extends its index", async () => {
    const session = await SessionStore.create(params(USER))
    const before = redis.expireCalls.length
    await SessionStore.updateTokens(session.id, "token", Math.floor(Date.now() / 1000) + 60, null)
    await SessionStore.updateTimeouts(session.id, 60_000, 8 * 60 * 60 * 1000)
    await SessionStore.setRlsBypass(session.id, Date.now() + 60_000)
    await SessionStore.updateTenantId(session.id, TENANT)
    const rewrites = redis.expireCalls.slice(before).filter((call) => call.key === userKey(USER) && call.mode === "GT")
    expect(rewrites).toHaveLength(4)
  })

  test("a touched session is still revocable after the index would otherwise have expired", async () => {
    const session = await SessionStore.create(params(USER, 720 * 60 * 60 * 1000))
    await SessionStore.touch(session.id)
    expect(await SessionStore.revokeAllForUser(TENANT, USER)).toBe(1)
    expect(await SessionStore.get(session.id)).toBeNull()
  })
})

describe("SessionStore.revokeAllForUser fails loudly", () => {
  test("throws when no Redis client is available", async () => {
    state.redisAvailable = false
    await expect(SessionStore.revokeAllForUser(TENANT, USER)).rejects.toThrow()
  })

  test("throws when the delete pipeline reports an error", async () => {
    await SessionStore.create(params(USER))
    redis.pipelineFailure = new Error("READONLY You can't write against a read only replica")
    await expect(SessionStore.revokeAllForUser(TENANT, USER)).rejects.toThrow()
  })

  test("returns zero when the user has no sessions", async () => {
    expect(await SessionStore.revokeAllForUser(TENANT, USER)).toBe(0)
  })
})
