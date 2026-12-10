import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import { createFakeSessionRedis, type FakeSessionRedis } from "./fake-session-redis.test-support"
import { createRecordingCookies } from "./recording-cookies.test-support"

const HOUR_MS = 60 * 60 * 1000

function strictExpiryRedis(): FakeSessionRedis {
  const inner = createFakeSessionRedis()
  return {
    ...inner,
    async set(key: string, value: string, ...rest: unknown[]) {
      const expiryAt = rest.indexOf("EX")
      const seconds = expiryAt >= 0 ? Number(rest[expiryAt + 1]) : null
      if (seconds !== null && (!Number.isInteger(seconds) || seconds <= 0)) {
        throw new Error("ERR invalid expire time in 'set' command")
      }
      return inner.set(key, value, ...rest)
    },
  }
}

const testState = {
  redis: strictExpiryRedis(),
  tenant: { consoleIdleTimeoutMinutes: 30, pciMode: false, consoleAbsoluteTimeoutHours: 0 } as Record<string, unknown>,
}

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({
    ENCRYPTION_KEY: "session-duration-test-encryption-key-0123456789",
    ADMIN_CONSOLE_URL: "http://localhost",
  }),
  isSecureCookies: () => false,
  cookieSameSite: () => "strict" as const,
}))
mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => testState.redis }))
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [testState.tenant] }) }) }) }),
}))
mock.module("#lib/server/interactive-sign-in.ts", () => ({
  recordInteractiveSignIn: async () => {},
  guestFromToken: () => null,
}))
mock.module("#lib/server/chat-session-cleanup.ts", () => ({
  wipeChatForAuthSession: async () => {},
  wipeChatForUser: async () => {},
}))
mock.module("#lib/server/credential-state-store.ts", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))

const { establishBrowserSession } = await import("./session-cookies")
const { SessionStore } = await import("./session-store")

const identity = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "user-duration-1",
  email: "owner@example.test",
  groups: ["admins"],
  directoryId: "local",
  idpType: "local",
  idpToken: null,
  idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
  refreshToken: null,
  clientIp: "203.0.113.10",
  credentialVersion: 0,
}

async function signIn() {
  const cookies = createRecordingCookies()
  await establishBrowserSession({ cookies, ...identity })
  const sessionCookie = cookies.sets().find((op) => op.name === "__session")
  if (!sessionCookie) throw new Error("no __session cookie was set")
  return { sessionId: sessionCookie.value, maxAge: sessionCookie.options?.maxAge }
}

beforeEach(() => {
  testState.redis = strictExpiryRedis()
  testState.tenant = { consoleIdleTimeoutMinutes: 30, pciMode: false, consoleAbsoluteTimeoutHours: 0 }
})

afterAll(() => {
  mock.restore()
})

describe("console session duration of 0 hours", () => {
  it("a stored session duration of 0 still signs in and enforces the 8 hour default absolute timeout", async () => {
    const { sessionId, maxAge } = await signIn()
    const session = await SessionStore.get(sessionId)
    expect(session).not.toBeNull()
    expect(session?.absoluteTimeoutMs).toBe(8 * HOUR_MS)
    expect(maxAge).toBe(8 * 60 * 60)
  })

  it("a configured session duration is the absolute timeout of the session", async () => {
    testState.tenant = { ...testState.tenant, consoleAbsoluteTimeoutHours: 2 }
    const { sessionId, maxAge } = await signIn()
    expect((await SessionStore.get(sessionId))?.absoluteTimeoutMs).toBe(2 * HOUR_MS)
    expect(maxAge).toBe(2 * 60 * 60)
  })

  it("the session store refuses to create a session without a positive lifetime", async () => {
    for (const lifetime of [{ absoluteTimeoutMs: 0 }, { idleTimeoutMs: 0 }, { absoluteTimeoutMs: -1 }]) {
      await expect(
        SessionStore.create({ ...identity, displayName: "Owner", idpToken: "", ...lifetime }),
      ).rejects.toThrow("Session lifetime must be positive")
    }
    expect(testState.redis.keys()).toEqual([])
  })
})
