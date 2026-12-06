import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import { createRecordingCookies } from "#lib/server/recording-cookies.test-support.ts"

const ADMIN_ORIGIN = "http://localhost"
const SESSION_ID = "s".repeat(43)

type StoredSession = { tenantId: string; userId: string; email: string }
type AuditCall = { event: string; details: Record<string, unknown> }

const state = {
  secureCookies: true,
  sessions: new Map<string, StoredSession>(),
  destroyed: [] as readonly string[],
  audits: [] as readonly AuditCall[],
}

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ADMIN_CONSOLE_URL: ADMIN_ORIGIN }),
  isSecureCookies: () => state.secureCookies,
  cookieSameSite: () => (state.secureCookies ? ("lax" as const) : ("strict" as const)),
}))
mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    get: async (id: string) => state.sessions.get(id) ?? null,
    destroy: async (id: string) => {
      state.destroyed = [...state.destroyed, id]
      state.sessions = new Map([...state.sessions].filter(([key]) => key !== id))
    },
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    state.audits = [...state.audits, { event, details }]
  },
}))

const { DELETE } = await import("./+server")

type LogoutEvent = Parameters<typeof DELETE>[0]

const EXPECTED_DELETES = (secure: boolean) => {
  const flags = { secure, sameSite: secure ? "lax" : "strict" }
  return [
    [secure ? "__Host-session" : "__session", { path: "/", ...flags }],
    [secure ? "__Host-csrf" : "__csrf", { path: "/", ...flags }],
  ]
}

function logout(input: { origin?: string; cookies?: Record<string, string> }) {
  const cookies = createRecordingCookies(input.cookies ?? {})
  const headers: Record<string, string> = input.origin ? { Origin: input.origin } : {}
  const request = new Request(`${ADMIN_ORIGIN}/api/v1/browser-sessions/current`, { method: "DELETE", headers })
  bindRequestClientAddress(request, "203.0.113.44")
  return { cookies, response: DELETE({ cookies, request } as unknown as LogoutEvent) }
}

beforeEach(() => {
  state.secureCookies = true
  state.sessions = new Map([[SESSION_ID, { tenantId: "tenant-1", userId: "user-1", email: "u@example.test" }]])
  state.destroyed = []
  state.audits = []
})

afterAll(() => {
  mock.restore()
})

describe("DELETE /api/v1/browser-sessions/current", () => {
  it("rejects a foreign Origin with 403 and leaves the session and cookies alone", async () => {
    const { cookies, response } = logout({ origin: "https://evil.example", cookies: { "__Host-session": SESSION_ID } })
    const res = await response
    expect(res.status).toBe(403)
    expect(state.destroyed).toEqual([])
    expect(state.audits).toEqual([])
    expect(cookies.operations()).toEqual([])
  })

  it("rejects a request with no Origin header with 403", async () => {
    const { response } = logout({ cookies: { "__Host-session": SESSION_ID } })
    expect((await response).status).toBe(403)
    expect(state.destroyed).toEqual([])
  })

  it("destroys the server-side session", async () => {
    const { response } = logout({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    const res = await response
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(state.destroyed).toEqual([SESSION_ID])
    expect(state.sessions.has(SESSION_ID)).toBe(false)
  })

  for (const secure of [true, false]) {
    it(`deletes both auth cookies with their paths and secure=${secure} flags`, async () => {
      state.secureCookies = secure
      const { cookies, response } = logout({
        origin: ADMIN_ORIGIN,
        cookies: { "__Host-session": SESSION_ID, "__Host-csrf": "c" },
      })
      await response
      expect(cookies.deletes().map((op) => [op.name, op.options])).toEqual(EXPECTED_DELETES(secure))
    })
  }

  it("writes the logout audit event with the session identity and client address", async () => {
    const { response } = logout({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": SESSION_ID } })
    await response
    expect(state.audits).toEqual([
      {
        event: "logout",
        details: {
          tenantId: "tenant-1",
          userId: "user-1",
          subjectSpace: "idp",
          email: "u@example.test",
          ip: "203.0.113.44",
        },
      },
    ])
  })

  it("with no session cookie still clears every auth cookie and writes no audit event", async () => {
    const { cookies, response } = logout({ origin: ADMIN_ORIGIN, cookies: { "__Host-csrf": "stale" } })
    const res = await response
    expect(res.status).toBe(204)
    expect(cookies.deletes().map((op) => [op.name, op.options])).toEqual(EXPECTED_DELETES(true))
    expect(state.destroyed).toEqual([])
    expect(state.audits).toEqual([])
  })

  it("with an already-expired session still destroys the ID and clears cookies without auditing", async () => {
    const stale = "x".repeat(43)
    const { cookies, response } = logout({ origin: ADMIN_ORIGIN, cookies: { "__Host-session": stale } })
    await response
    expect(state.destroyed).toEqual([stale])
    expect(state.audits).toEqual([])
    expect(cookies.deletes()).toHaveLength(2)
  })
})
