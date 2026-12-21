import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualRuntimeEnv from "#runtime-env"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import type { SessionData } from "./session-store"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"
const SESSION_ID = "console-session-identifier-value-0001"

const state = {
  session: null as SessionData | null,
  consoleAccess: false,
  accessChecks: [] as Array<Record<string, unknown>>,
  destroyed: [] as string[],
}

mock.module("./console-access", () => ({
  ConsoleAccess: {
    REFUSAL_CODE: "console_access_denied",
    REFUSAL_MESSAGE: "This account signs in to Ellmgate apps. It has no access to the management console.",
    allowedFor: async (_key: object, subject: Record<string, unknown>) => {
      state.accessChecks.push(subject)
      return state.consoleAccess
    },
  },
}))
mock.module("#runtime-env", () => ({
  ...actualRuntimeEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))
mock.module("./audit", () => ({ auditLogAccessDenial: async () => undefined }))
mock.module("./auth-mode", () => ({
  resolveAuthMode: () => "local",
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))
mock.module("./principal-subject", () => ({
  resolveIdpSubjectForPrincipal: async () => "local:member@example.test",
  resolveCallerPrincipal: async () => ({ subjectId: "local:member@example.test", isOwner: false }),
}))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    verifyAccessToken: async () => ({
      tid: TENANT_ID,
      sub: USER_ID,
      email: "member@example.test",
      groups: [],
      clientId: "ellmgate-tui",
      cv: 0,
    }),
  },
}))
mock.module("./license-enforcement", () => ({ getEffectiveLicense: async () => ({ tier: "community" }) }))
mock.module("./agent-caller", () => ({
  findAgentCallerUser: async () => ({ id: USER_ID, email: "member@example.test", displayName: "M", suspendedAt: null }),
}))
mock.module("./credential-state-store", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))
mock.module("./session-store", () => ({
  SessionStore: {
    get: async () => state.session,
    destroy: async (id: string) => {
      state.destroyed.push(id)
    },
    touch: async () => {},
    needsTokenRefresh: () => false,
    updateTenantId: async () => {},
    updateTokens: async () => {},
  },
}))
mock.module("./auto-provision", () => ({ ensureTenant: async () => TENANT_ID, ensureUser: async () => {} }))

const { requireAuth } = await import("./auth")

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

const BEARER_HEADER = base64Url({ alg: "RS256" })
const BEARER_PAYLOAD = base64Url({ iat: Math.floor(Date.now() / 1000) })
const BEARER = `${BEARER_HEADER}.${BEARER_PAYLOAD}.sig`

function consoleSession(): SessionData {
  return {
    id: SESSION_ID,
    csrfToken: "csrf",
    tenantId: TENANT_ID,
    userId: "local:member@example.test",
    email: "member@example.test",
    displayName: "Member",
    groups: [],
    directoryId: "local",
    idpType: "local",
    idpToken: "",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    idleTimeoutMs: 30 * 60 * 1000,
    absoluteTimeoutMs: 8 * 60 * 60 * 1000,
    createdFromIp: "127.0.0.1",
    credentialVersion: 0,
  }
}

async function outcome(path: string, credential: "bearer" | "session", method = "GET") {
  const headers =
    credential === "bearer"
      ? { Authorization: `Bearer ${BEARER}` }
      : { Cookie: `${ConsoleCookieNames.session(actualRuntimeEnv.isSecureCookies())}=${SESSION_ID}` }
  try {
    const context = await requireAuth(new Request(`https://console.example.test${path}`, { method, headers }))
    return { status: 200, userId: context.userId }
  } catch (error) {
    const refusal = error as { status: number; code?: string }
    return { status: refusal.status, code: refusal.code }
  }
}

beforeEach(() => {
  state.session = consoleSession()
  state.consoleAccess = false
  state.accessChecks = []
  state.destroyed = []
})

describe("cookie-authenticated console API calls", () => {
  for (const path of [
    "/api/v1/users",
    "/api/v1/models",
    "/api/v1/policies",
    "/api/v1/mcp-servers",
    "/api/v1/me/password",
  ]) {
    test(`refuse ${path} for a console session without console_access and end the session`, async () => {
      expect(await outcome(path, "session")).toEqual({ status: 403, code: "console_access_denied" })
      expect(state.destroyed).toEqual([SESSION_ID])
    })
  }

  test("work for a console session with console_access", async () => {
    state.consoleAccess = true
    expect(await outcome("/api/v1/users", "session")).toEqual({ status: 200, userId: "local:member@example.test" })
    expect(state.accessChecks).toEqual([{ tenantId: TENANT_ID, userId: "local:member@example.test", roles: [] }])
  })

  test("stop working at the next request once console_access is removed", async () => {
    state.consoleAccess = true
    expect((await outcome("/api/v1/users", "session")).status).toBe(200)
    state.consoleAccess = false
    expect(await outcome("/api/v1/users", "session")).toEqual({ status: 403, code: "console_access_denied" })
  })
})

describe("bearer-authenticated client calls by a standard user", () => {
  for (const [path, method] of [
    ["/api/v1/device/bootstrap", "POST"],
    ["/api/v1/device/config", "GET"],
    ["/api/v1/device/heartbeat", "POST"],
    ["/api/v1/me/password", "PUT"],
  ] as const) {
    test(`${method} ${path} is unaffected by console_access`, async () => {
      expect(await outcome(path, "bearer", method)).toEqual({ status: 200, userId: USER_ID })
      expect(state.accessChecks).toEqual([])
    })
  }
})
