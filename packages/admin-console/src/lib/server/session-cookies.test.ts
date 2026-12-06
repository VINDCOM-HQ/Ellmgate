import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import * as actualEnv from "#runtime-env"
import { createFakeSessionRedis, type FakeSessionRedis } from "./fake-session-redis.test-support"
import { createRecordingCookies } from "./recording-cookies.test-support"

const ADMIN_ORIGIN = "http://localhost"
const testState = {
  redis: createFakeSessionRedis() as FakeSessionRedis,
  secureCookies: false,
  wipedAuthSessions: [] as readonly string[],
}

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY: "session-cookies-test-encryption-key-0123456789", ADMIN_CONSOLE_URL: ADMIN_ORIGIN }),
  isSecureCookies: () => testState.secureCookies,
  cookieSameSite: () => (testState.secureCookies ? ("lax" as const) : ("strict" as const)),
}))
mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => testState.redis }))
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) }),
}))
const signInRecords: Array<Record<string, unknown>> = []
mock.module("#lib/server/interactive-sign-in.ts", () => ({
  recordInteractiveSignIn: async (input: Record<string, unknown>) => {
    signInRecords.push(input)
  },
  guestFromToken: () => null,
}))
mock.module("#lib/server/chat-session-cleanup.ts", () => ({
  wipeChatForAuthSession: async (id: string) => {
    testState.wipedAuthSessions = [...testState.wipedAuthSessions, id]
  },
  wipeChatForUser: async () => {},
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({ IdentityProviderStore: { ssoEnv: () => ({}) } }))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  enterpriseScannersLoaded: () => false,
  getLoadedEnterpriseScanners: () => ({}),
  loadEnterpriseOidcLogin: async () => ({
    refreshTokens: async () => ({
      rejected: false,
      idpToken: "refreshed-idp-token",
      idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
      refreshToken: "refreshed-refresh-token",
    }),
  }),
}))
mock.module("#lib/server/auth-mode.ts", () => ({ ssoEnvConfigured: () => true }))
mock.module("#lib/server/auth.ts", () => ({ auditAuthEvent: async () => {} }))
mock.module("#lib/server/credential-state-store.ts", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))

const { establishBrowserSession, clearAuthCookies } = await import("./session-cookies")
const { SessionStore } = await import("./session-store")
const refreshRoute = await import("../../routes/api/v1/browser-sessions/current/refreshes/+server")

type RefreshEvent = Parameters<typeof refreshRoute.POST>[0]

const identity = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "user-login-1",
  email: "owner@example.test",
  groups: ["admins"],
  directoryId: "local",
  idpType: "local",
  idpToken: null,
  idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
  refreshToken: null,
  clientIp: "203.0.113.10",
}

async function createPriorSession(userId = identity.userId) {
  return SessionStore.create({
    ...identity,
    userId,
    displayName: "Prior",
    idpToken: "",
    refreshToken: "prior-refresh-token",
  })
}

async function refreshWith(sessionId: string): Promise<Response> {
  const cookies = createRecordingCookies({ __session: sessionId })
  const request = new Request(`${ADMIN_ORIGIN}/api/v1/browser-sessions/current/refreshes`, {
    method: "POST",
    headers: { Origin: ADMIN_ORIGIN },
  })
  return refreshRoute.POST({ cookies, request } as unknown as RefreshEvent)
}

function newSessionIdFrom(cookies: ReturnType<typeof createRecordingCookies>): string {
  const set = cookies.sets().find((op) => op.name === "__session")
  if (!set) throw new Error("no __session cookie was set")
  return set.value
}

beforeEach(() => {
  testState.redis = createFakeSessionRedis()
  testState.wipedAuthSessions = []
  testState.secureCookies = false
})

afterAll(() => {
  mock.restore()
})

describe("establishBrowserSession regenerates the session at login (ASVS V7)", () => {
  it("destroys the incoming __session so the old ID no longer resolves", async () => {
    const prior = await createPriorSession()
    const cookies = createRecordingCookies({ __session: prior.id, __csrf: prior.csrfToken })

    await establishBrowserSession({ cookies, ...identity })

    const freshId = newSessionIdFrom(cookies)
    expect(freshId).not.toBe(prior.id)
    expect(await SessionStore.get(prior.id)).toBeNull()
    expect(await SessionStore.get(freshId)).not.toBeNull()
    expect(testState.wipedAuthSessions).toContain(prior.id)
  })

  it("the old session ID returns 401 after login", async () => {
    const prior = await createPriorSession()
    const before = await refreshWith(prior.id)
    expect(before.status).toBe(200)

    const cookies = createRecordingCookies({ __session: prior.id })
    await establishBrowserSession({ cookies, ...identity })

    const after = await refreshWith(prior.id)
    expect(after.status).toBe(401)
    expect(await after.json()).toMatchObject({ error: { message: "Session expired" } })
  })

  it("destroys a prior session that belonged to a different user (fixation)", async () => {
    const planted = await createPriorSession("attacker-user")
    const cookies = createRecordingCookies({ __session: planted.id })

    await establishBrowserSession({ cookies, ...identity })

    expect(await SessionStore.get(planted.id)).toBeNull()
    expect(newSessionIdFrom(cookies)).not.toBe(planted.id)
  })

  it("tolerates an unknown incoming ID and still logs in", async () => {
    const cookies = createRecordingCookies({ __session: "x".repeat(43) })
    const destroy = spyOn(SessionStore, "destroy")
    try {
      await establishBrowserSession({ cookies, ...identity })
      expect(destroy).toHaveBeenCalledWith("x".repeat(43))
      expect(await SessionStore.get(newSessionIdFrom(cookies))).not.toBeNull()
    } finally {
      destroy.mockRestore()
    }
  })

  it("does not call destroy when the browser had no session", async () => {
    const cookies = createRecordingCookies()
    const destroy = spyOn(SessionStore, "destroy")
    try {
      await establishBrowserSession({ cookies, ...identity })
      expect(destroy).not.toHaveBeenCalled()
    } finally {
      destroy.mockRestore()
    }
  })
})

const srcRoot = join(import.meta.dir, "..", "..")

function sourceFiles(dir: string): readonly string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    if (!entry.endsWith(".ts") || /\.test(-support)?\.ts$/.test(entry)) return []
    return [full]
  })
}

function sourcesContaining(needle: string): readonly string[] {
  return sourceFiles(srcRoot)
    .filter((file) => readFileSync(file, "utf8").includes(needle))
    .map((file) => relative(srcRoot, file).replaceAll("\\", "/"))
    .sort()
}

describe("every browser login path goes through establishBrowserSession", () => {
  it("only session-cookies.ts and the e2e fixture mint sessions directly", () => {
    const creators = sourcesContaining("SessionStore.create(")
    expect(creators).toEqual(["lib/server/e2e-wiki-fixture.ts", "lib/server/session-cookies.ts"])
  }, 30_000)

  it("the password and authorization code sign-ins and first-run setup all establish the browser session", () => {
    for (const path of [
      ["lib", "server", "browser-sessions", "password-sign-in.ts"],
      ["lib", "server", "browser-sessions", "code-sign-in.ts"],
      ["routes", "api", "v1", "setup", "+server.ts"],
    ]) {
      const source = readFileSync(join(srcRoot, ...path), "utf8")
      expect(source).toMatch(/await establishBrowserSession\(\{\n\s+cookies/)
    }
  })
})

describe("clearAuthCookies deletes every auth cookie with explicit flags", () => {
  const expectedPaths = (secure: boolean) =>
    [
      [secure ? "__Host-session" : "__session", "/"],
      [secure ? "__Host-csrf" : "__csrf", "/"],
    ] as const

  for (const secure of [true, false]) {
    it(`uses secure=${secure} and the matching SameSite on every delete`, () => {
      testState.secureCookies = secure
      const cookies = createRecordingCookies(Object.fromEntries(expectedPaths(secure).map(([name]) => [name, "x"])))

      clearAuthCookies(cookies)

      const sameSite = secure ? "lax" : "strict"
      expect(cookies.deletes().map((op) => [op.name, op.options])).toEqual(
        expectedPaths(secure).map(([name, path]) => [name, { path, secure, sameSite }]),
      )
      expect(cookies.getAll()).toEqual([])
    })
  }

  it("still issues every delete when the browser sent no cookies", () => {
    const cookies = createRecordingCookies()
    clearAuthCookies(cookies)
    expect(cookies.deletes().map((op) => op.name)).toEqual(["__session", "__csrf"])
  })

  it("login sets the session cookies and deletes nothing", async () => {
    testState.secureCookies = true
    const cookies = createRecordingCookies()

    await establishBrowserSession({ cookies, ...identity })

    expect(cookies.deletes()).toEqual([])
    expect(cookies.get("__Host-session")).toBeDefined()
    expect(cookies.get("__Host-csrf")).toBeDefined()
    expect(cookies.get("__session")).toBeUndefined()
  })

  it("no production module deletes a cookie except through session-cookies.ts", () => {
    expect(sourcesContaining("cookies.delete(")).toEqual(["lib/server/session-cookies.ts"])
  }, 30_000)
})

describe("establishBrowserSession records the sign-in against the checked credential version", () => {
  it("passes the session's credential version so a sign-in that raced a credential change writes nothing", async () => {
    signInRecords.length = 0
    await establishBrowserSession({ cookies: createRecordingCookies(), ...identity, credentialVersion: 7 })
    expect(signInRecords).toHaveLength(1)
    expect(signInRecords[0]).toMatchObject({
      tenantId: identity.tenantId,
      subject: identity.userId,
      credentialVersion: 7,
    })
  })
})
