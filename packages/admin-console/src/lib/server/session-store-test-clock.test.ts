import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomBytes } from "node:crypto"
import * as actualEnv from "#runtime-env"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"

const ENCRYPTION_KEY = randomBytes(32).toString("hex")
const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

function createFakeRedis() {
  const store = new Map<string, string>()
  const sets = new Map<string, Set<string>>()
  return {
    store,
    async set(key: string, value: string) {
      store.set(key, value)
      return "OK"
    },
    async get(key: string) {
      return store.get(key) ?? null
    },
    async del(key: string) {
      return store.delete(key) ? 1 : 0
    },
    async sadd(key: string, member: string) {
      sets.set(key, new Set([...(sets.get(key) ?? []), member]))
      return 1
    },
    async srem(key: string, ...members: string[]) {
      const remaining = [...(sets.get(key) ?? [])].filter((member) => !members.includes(member))
      sets.set(key, new Set(remaining))
      return members.length
    },
    async smembers(key: string) {
      return [...(sets.get(key) ?? [])]
    },
    async expire() {
      return 1
    },
  }
}

const params = {
  tenantId: "tenant-1",
  userId: "user-1",
  email: "alice@example.com",
  displayName: "Alice Example",
  groups: [],
  directoryId: "dir-1",
  idpType: "local",
  idpToken: "token",
  idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
  refreshToken: null,
  clientIp: "203.0.113.5",
}

let fakeRedis: ReturnType<typeof createFakeRedis>
let clock: TestClockHarness
let SessionStore: typeof import("./session-store").SessionStore

beforeEach(async () => {
  fakeRedis = createFakeRedis()
  clock = startTestClock()
  mock.module("./server-logger", () => ({
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  }))
  mock.module("./redis", () => ({ getCommandClient: async () => fakeRedis }))
  mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ENCRYPTION_KEY }) }))
  mock.module("./credential-state-store", () => ({
    CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
  }))
  mock.module("./chat-session-cleanup", () => ({
    wipeChatForAuthSession: async () => undefined,
    wipeChatForUser: async () => undefined,
  }))
  SessionStore = (await import("./session-store")).SessionStore
})

afterEach(() => {
  clock.restore()
})

describe("browser session timeouts under the test clock", () => {
  test("an idle session ends once the clock moves past the idle timeout", async () => {
    const session = await SessionStore.create({ ...params, idleTimeoutMs: 30 * MINUTE_MS })
    clock.setOffset(29 * MINUTE_MS)
    expect(await SessionStore.get(session.id)).not.toBeNull()
    clock.setOffset(31 * MINUTE_MS)
    expect(await SessionStore.get(session.id)).toBeNull()
    expect(fakeRedis.store.has(`session:${session.id}`)).toBe(false)
  })

  test("activity recorded under the moved clock keeps the session alive", async () => {
    const session = await SessionStore.create({ ...params, idleTimeoutMs: 30 * MINUTE_MS })
    clock.setOffset(20 * MINUTE_MS)
    await SessionStore.touch(session.id)
    clock.setOffset(45 * MINUTE_MS)
    expect(await SessionStore.get(session.id)).not.toBeNull()
  })

  test("a session ends at the absolute timeout even while active", async () => {
    const session = await SessionStore.create({
      ...params,
      idleTimeoutMs: 24 * HOUR_MS,
      absoluteTimeoutMs: 8 * HOUR_MS,
    })
    clock.setOffset(7 * HOUR_MS)
    await SessionStore.touch(session.id)
    expect(await SessionStore.get(session.id)).not.toBeNull()
    clock.setOffset(8 * HOUR_MS + MINUTE_MS)
    expect(await SessionStore.get(session.id)).toBeNull()
  })

  test("the token refresh decision follows the moved clock", async () => {
    const session = await SessionStore.create(params)
    expect(SessionStore.needsTokenRefresh(session)).toBe(false)
    clock.setOffset(HOUR_MS)
    expect(SessionStore.needsTokenRefresh(session)).toBe(true)
  })
})
