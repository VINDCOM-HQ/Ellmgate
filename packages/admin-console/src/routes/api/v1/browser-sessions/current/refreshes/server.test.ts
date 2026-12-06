import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import * as actualEnterpriseLoader from "#lib/server/enterprise-loader.ts"
import { createRecordingCookies } from "#lib/server/recording-cookies.test-support.ts"

const ADMIN_ORIGIN = "http://localhost"
const SESSION_ID = "s".repeat(43)

type StoredSession = {
  tenantId: string
  userId: string
  email: string
  refreshToken: string | null
  idpToken: string
}
type RefreshResult =
  | { rejected: true }
  | { rejected: false; idpToken: string; idpTokenExp: number; refreshToken: string | null }

const state = {
  sessions: new Map<string, StoredSession>(),
  destroyed: [] as readonly string[],
  updated: [] as readonly string[],
  refreshResult: { rejected: true } as RefreshResult,
  refreshThrows: false,
  refreshInputs: [] as readonly Record<string, unknown>[],
}

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ADMIN_CONSOLE_URL: ADMIN_ORIGIN }),
  isSecureCookies: () => true,
  cookieSameSite: () => "lax" as const,
}))
mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    get: async (id: string) => state.sessions.get(id) ?? null,
    destroy: async (id: string) => {
      state.destroyed = [...state.destroyed, id]
      state.sessions = new Map([...state.sessions].filter(([key]) => key !== id))
    },
    updateTokens: async (id: string) => {
      state.updated = [...state.updated, id]
    },
  },
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({ IdentityProviderStore: { ssoEnv: () => ({}) } }))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualEnterpriseLoader,
  loadEnterpriseOidcLogin: async () => ({
    refreshTokens: async (input: Record<string, unknown>) => {
      state.refreshInputs = [...state.refreshInputs, input]
      if (state.refreshThrows) throw new Error("idp unreachable")
      return state.refreshResult
    },
  }),
}))
mock.module("#lib/server/auth-mode.ts", () => ({ ssoEnvConfigured: () => true }))
mock.module("#lib/server/auth.ts", () => ({ auditAuthEvent: async () => {} }))

const { POST } = await import("./+server")

type RefreshEvent = Parameters<typeof POST>[0]

const EXPECTED_DELETES = [
  ["__Host-session", { path: "/", secure: true, sameSite: "lax" }],
  ["__Host-csrf", { path: "/", secure: true, sameSite: "lax" }],
]

function refresh(input: { origin?: string; cookies?: Record<string, string> }) {
  const cookies = createRecordingCookies(input.cookies ?? {})
  const headers: Record<string, string> = {}
  if (input.origin) headers.Origin = input.origin
  const request = new Request(`${ADMIN_ORIGIN}/api/v1/browser-sessions/current/refreshes`, { method: "POST", headers })
  return { cookies, response: POST({ cookies, request } as unknown as RefreshEvent) }
}

beforeEach(() => {
  state.sessions = new Map([
    [
      SESSION_ID,
      { tenantId: "tenant-1", userId: "user-1", email: "u@example.test", refreshToken: "rt", idpToken: "id-1" },
    ],
  ])
  state.destroyed = []
  state.updated = []
  state.refreshResult = { rejected: true }
  state.refreshThrows = false
  state.refreshInputs = []
})

afterAll(() => {
  mock.restore()
})

describe("POST /api/v1/browser-sessions/current/refreshes", () => {
  it("rejects a foreign Origin with 403 without touching the session or cookies", async () => {
    const { cookies, response } = refresh({ origin: "https://evil.example", cookies: { "__Host-session": SESSION_ID } })
    expect((await response).status).toBe(403)
    expect(state.destroyed).toEqual([])
    expect(state.updated).toEqual([])
    expect(cookies.operations()).toEqual([])
  })

  it("returns 401 when there is no session cookie", async () => {
    const { cookies, response } = refresh({ origin: ADMIN_ORIGIN })
    const res = await response
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { message: "No session" } })
    expect(cookies.operations()).toEqual([])
  })

  it("clears every auth cookie with explicit flags when the session has expired", async () => {
    const { cookies, response } = refresh({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": "x".repeat(43) } })
    const res = await response
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { message: "Session expired" } })
    expect(cookies.deletes().map((op) => [op.name, op.options])).toEqual(EXPECTED_DELETES)
  })

  it("destroys the session and clears every auth cookie when the IdP rejects the refresh", async () => {
    const { cookies, response } = refresh({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    const res = await response
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { message: "Refresh token expired" } })
    expect(state.destroyed).toEqual([SESSION_ID])
    expect(cookies.deletes().map((op) => [op.name, op.options])).toEqual(EXPECTED_DELETES)
  })

  it("keeps the session and cookies when the IdP is unreachable", async () => {
    state.refreshThrows = true
    const { cookies, response } = refresh({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    expect((await response).status).toBe(502)
    expect(state.destroyed).toEqual([])
    expect(cookies.deletes()).toEqual([])
  })

  it("updates the stored tokens on a successful refresh and deletes no cookies", async () => {
    state.refreshResult = { rejected: false, idpToken: "t", idpTokenExp: 1_900_000_000, refreshToken: "rt2" }
    const { cookies, response } = refresh({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    const res = await response
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { expiresAt: "2030-03-17T17:46:40.000Z" } })
    expect(state.updated).toEqual([SESSION_ID])
    expect(cookies.deletes()).toEqual([])
  })

  it("hands the stored ID token to the refresh so the refreshed identity is checked against it", async () => {
    state.refreshResult = { rejected: false, idpToken: "t", idpTokenExp: 1, refreshToken: "rt2" }
    const { response } = refresh({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    expect((await response).status).toBe(200)
    expect(state.refreshInputs[0]).toMatchObject({ refreshToken: "rt", idToken: "id-1" })
  })
})
