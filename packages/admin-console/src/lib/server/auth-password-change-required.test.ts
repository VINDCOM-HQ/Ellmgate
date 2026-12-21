import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualRuntimeEnv from "#runtime-env"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import type { SessionData } from "./session-store"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"
const SESSION_ID = "restricted-session-identifier-value"

const state = { session: null as SessionData | null }
const denials: number[] = []

mock.module("./console-access", () => ({
  ConsoleAccess: {
    PERMISSION: "console_access",
    REFUSAL_CODE: "console_access_denied",
    REFUSAL_MESSAGE: "This account signs in to Ellmgate apps. It has no access to the management console.",
    REFUSAL_PAGE: "/login/app-account",
    grants: (flags: Record<string, unknown>) => flags.console_access === true,
    allowed: async () => true,
    allowedFor: async () => true,
  },
}))
mock.module("#runtime-env", () => ({
  ...actualRuntimeEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))
mock.module("./audit", () => ({
  auditLogAccessDenial: async (input: { status: number }) => {
    denials.push(input.status)
  },
}))
mock.module("./auth-mode", () => ({
  resolveAuthMode: () => "local",
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))
mock.module("./principal-subject", () => ({
  resolveIdpSubjectForPrincipal: async () => null,
  resolveCallerPrincipal: async () => ({ subjectId: null, isOwner: false }),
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
  CredentialStateStore: {
    read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }),
  },
}))
mock.module("./session-store", () => ({
  SessionStore: {
    get: async () => state.session,
    destroy: async () => {},
    touch: async () => {},
    needsTokenRefresh: () => false,
    updateTenantId: async () => {},
    updateTokens: async () => {},
  },
}))
mock.module("./auto-provision", () => ({
  ensureTenant: async () => TENANT_ID,
  ensureUser: async () => {},
}))

const { requireAuth } = await import("./auth")

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

const BEARER = `${base64Url({ alg: "RS256" })}.${base64Url({ iat: Math.floor(Date.now() / 1000) })}.sig`

function session(passwordChangeRequired: boolean): SessionData {
  return {
    id: SESSION_ID,
    csrfToken: "csrf",
    tenantId: TENANT_ID,
    userId: USER_ID,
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
    ...(passwordChangeRequired ? { passwordChangeRequired: true } : {}),
  }
}

function request(path: string, credential: "bearer" | "session"): Request {
  const headers =
    credential === "bearer"
      ? { Authorization: `Bearer ${BEARER}` }
      : { Cookie: `${ConsoleCookieNames.session(actualRuntimeEnv.isSecureCookies())}=${SESSION_ID}` }
  return new Request(`https://console.example.test${path}`, { method: "POST", headers })
}

async function outcome(path: string, credential: "bearer" | "session") {
  try {
    const context = await requireAuth(request(path, credential))
    return { status: 200, userId: context.userId }
  } catch (error) {
    const refusal = error as { status: number; code?: string; message: string }
    return { status: refusal.status, code: refusal.code, message: refusal.message }
  }
}

beforeEach(() => {
  state.session = null
  denials.length = 0
})

describe("a bearer access token", () => {
  test("carries no password change state and is unaffected by it", async () => {
    expect(await outcome("/api/v1/device/config", "bearer")).toMatchObject({ status: 200 })
  })
})

describe("a console session signed in with a temporary password", () => {
  test("is refused on every API route except change-password with a clear message", async () => {
    state.session = session(true)
    const result = await outcome("/api/v1/users", "session")
    expect(result).toMatchObject({ status: 403, code: "password_change_required" })
    expect(result.message).toContain("new password")
  })

  test("may call change-password", async () => {
    state.session = session(true)
    expect(await outcome("/api/v1/me/password", "session")).toMatchObject({ status: 200 })
  })

  test("an unrestricted session is unaffected", async () => {
    state.session = session(false)
    expect(await outcome("/api/v1/users", "session")).toMatchObject({ status: 200 })
  })
})
