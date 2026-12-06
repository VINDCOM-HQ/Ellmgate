import { describe, expect, test, mock, beforeEach } from "bun:test"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { isSecureCookies } from "#runtime-env"
import { randomBytes } from "node:crypto"
import type { SessionData } from "./session-store"
import { ApiError, handleError } from "./api-utils"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"
const SESSION_ID = "s3cr3t-session-identifier-value"
const BEARER_TOKEN = "eyJhbGciOiJSUzI1NiJ9.super-secret-bearer-payload.sig"

const SESSION_COOKIE = ConsoleCookieNames.session(isSecureCookies())

interface DenialCall {
  readonly status: number
  readonly auth?: { tenantId: string; userId: string; email: string }
  readonly requiredPermission?: string
  readonly path: string
  readonly method: string
}

let sessionRecord: SessionData | null = null
let authMode: "sso" | "local" = "sso"
const destroyedSessions: string[] = []
let matchedRoles: Array<{ permissions: Record<string, boolean> }> = []
let auditThrows = false
const denialCalls: DenialCall[] = []
const loggedEntries: Array<{ level: string; message: string; context?: Record<string, unknown> }> = []
let provisionedTenantId = TENANT_ID
let ensureUserThrows = false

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
mock.module("./server-logger", () => {
  const capture = (level: string) => (message: string, context?: Record<string, unknown>) => {
    loggedEntries.push({ level, message, context })
  }
  return {
    logger: {
      debug: capture("debug"),
      info: capture("info"),
      warn: capture("warn"),
      error: capture("error"),
      runWithContext: <T>(_context: unknown, fn: () => T) => fn(),
    },
  }
})

mock.module("./audit", () => ({
  auditLogAccessDenial: async (params: {
    request: Request
    status: number
    auth?: { tenantId: string; userId: string; email: string }
    requiredPermission?: string
  }) => {
    if (auditThrows) throw new Error("audit trail unavailable")
    const url = new URL(params.request.url)
    denialCalls.push({
      status: params.status,
      auth: params.auth,
      requiredPermission: params.requiredPermission,
      path: url.pathname,
      method: params.request.method,
    })
  },
}))

mock.module("./session-store", () => ({
  SessionStore: {
    get: async () => sessionRecord,
    destroy: async (id: string) => {
      destroyedSessions.push(id)
    },
    touch: async () => {},
    needsTokenRefresh: () => false,
    updateTenantId: async () => {},
    updateTokens: async () => {},
  },
}))

mock.module("./auto-provision", () => ({
  ensureTenant: async () => provisionedTenantId,
  ensureUser: async () => {
    if (ensureUserThrows) throw new Error("user table unavailable")
  },
}))

mock.module("./subject-role-resolution", () => ({
  matchRolesForTenantSubject: async () => matchedRoles,
}))

mock.module("./auth-mode", () => ({
  resolveAuthMode: () => authMode,
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))

mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = {
        from: () => builder,
        where: async () => [],
      }
      return builder
    },
  }),
}))

const { constantTimeEqual, validateCsrf, requireAuth, requireRole } = await import("./auth")

function makeSession(csrfToken: string): SessionData {
  return {
    id: "sess-1",
    csrfToken,
    tenantId: "tenant-1",
    userId: "user-1",
    email: "user@example.com",
    displayName: "User",
    groups: [],
    directoryId: "dir-1",
    idpType: "entra",
    idpToken: "token",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    idleTimeoutMs: 30 * 60 * 1000,
    absoluteTimeoutMs: 8 * 60 * 60 * 1000,
    createdFromIp: "127.0.0.1",
  }
}

function makeRequest(csrfHeader: string | null, method = "POST"): Request {
  const headers = new Headers()
  if (csrfHeader !== null) headers.set("x-csrf-token", csrfHeader)
  return new Request("https://admin.example.com/api/v1/models", { method, headers })
}

describe("constantTimeEqual", () => {
  test("returns true for identical hex strings", () => {
    const token = randomBytes(32).toString("hex")
    expect(constantTimeEqual(token, token)).toBe(true)
  })

  test("returns false for same-length but different content", () => {
    const a = randomBytes(32).toString("hex")
    const b = randomBytes(32).toString("hex")
    expect(constantTimeEqual(a, b)).toBe(false)
  })

  test("returns false (does NOT throw) when lengths differ — length guard", () => {
    expect(() => constantTimeEqual("abcd", "abcdef")).not.toThrow()
    expect(constantTimeEqual("abcd", "abcdef")).toBe(false)
    expect(constantTimeEqual("", "abcdef")).toBe(false)
    expect(constantTimeEqual("abcdef", "")).toBe(false)
  })

  test("returns true for two empty strings", () => {
    expect(constantTimeEqual("", "")).toBe(true)
  })
})

describe("validateCsrf", () => {
  const csrfToken = randomBytes(32).toString("hex")
  const session = makeSession(csrfToken)

  test("passes when header matches the session token", () => {
    expect(() => validateCsrf(makeRequest(csrfToken), session)).not.toThrow()
  })

  test("rejects a forged token of the same length with 403 (not 500)", () => {
    const forged = randomBytes(32).toString("hex")
    try {
      validateCsrf(makeRequest(forged), session)
      throw new Error("expected validateCsrf to throw")
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).status).toBe(403)
    }
  })

  test("rejects a forged token of a DIFFERENT length with 403 (length guard, not 500)", () => {
    try {
      validateCsrf(makeRequest("deadbeef"), session)
      throw new Error("expected validateCsrf to throw")
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).status).toBe(403)
    }
  })

  test("rejects a missing CSRF header with 403 (null guard, no Buffer.from crash)", () => {
    try {
      validateCsrf(makeRequest(null), session)
      throw new Error("expected validateCsrf to throw")
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).status).toBe(403)
    }
  })

  test.each(["GET", "HEAD", "OPTIONS"])("skips validation for safe method %s", (method) => {
    expect(() => validateCsrf(makeRequest("bogus", method), session)).not.toThrow()
    expect(() => validateCsrf(makeRequest(null, method), session)).not.toThrow()
  })
})

function makeAuthenticatedSession(): SessionData {
  return {
    ...makeSession(randomBytes(32).toString("hex")),
    id: SESSION_ID,
    tenantId: TENANT_ID,
    userId: USER_ID,
    email: "denied@example.com",
    directoryId: TENANT_ID,
  }
}

function makeApiRequest(options?: { method?: string; path?: string; cookie?: boolean; bearer?: boolean }): Request {
  const headers = new Headers()
  if (options?.cookie) headers.set("Cookie", `${SESSION_COOKIE}=${SESSION_ID}`)
  if (options?.bearer) headers.set("Authorization", `Bearer ${BEARER_TOKEN}`)
  return new Request(`https://admin.example.com${options?.path ?? "/api/v1/models"}`, {
    method: options?.method ?? "POST",
    headers,
  })
}

async function captureDenial(run: () => Promise<unknown>): Promise<{ status: number; body: { error: string } }> {
  try {
    await run()
    throw new Error("expected the call to be denied")
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError)
    const response = handleError(e)
    return { status: response.status, body: (await response.json()) as { error: string } }
  }
}

describe("single sign-on sessions after the console falls back to local sign-in", () => {
  beforeEach(() => {
    denialCalls.length = 0
    destroyedSessions.length = 0
    sessionRecord = null
    matchedRoles = []
    auditThrows = false
    authMode = "sso"
  })

  test("an identity provider session is ended and refused with 401 in local sign-in mode", async () => {
    authMode = "local"
    sessionRecord = makeAuthenticatedSession()
    const denied = await captureDenial(() => requireAuth(makeApiRequest({ cookie: true })))
    expect(denied.status).toBe(401)
    expect(destroyedSessions).toEqual([SESSION_ID])
  })

  test("a local session keeps working in local sign-in mode", async () => {
    authMode = "local"
    sessionRecord = { ...makeAuthenticatedSession(), idpType: "local", directoryId: "local" }
    await requireAuth(makeApiRequest({ cookie: true }))
    expect(destroyedSessions).toEqual([])
  })

  test("an identity provider session keeps working while single sign-on is active", async () => {
    sessionRecord = makeAuthenticatedSession()
    await requireAuth(makeApiRequest({ cookie: true }))
    expect(destroyedSessions).toEqual([])
  })
})

describe("access-control denial auditing", () => {
  beforeEach(() => {
    denialCalls.length = 0
    sessionRecord = null
    matchedRoles = []
    auditThrows = false
  })

  test("a request with no credentials is per-request detail, logged at debug and never at warn", async () => {
    loggedEntries.length = 0
    await captureDenial(() => requireAuth(makeApiRequest()))
    expect(loggedEntries.find((entry) => entry.message === "no auth token found")?.level).toBe("debug")
    expect(loggedEntries.some((entry) => entry.level === "warn")).toBe(false)
  })

  test("a 401 with no credentials writes exactly one denial and leaves the response unchanged", async () => {
    const request = makeApiRequest()
    const denied = await captureDenial(() => requireAuth(request))

    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ error: { message: "Missing or invalid authentication" } })

    expect(denialCalls.length).toBe(1)
    expect(denialCalls[0]).toEqual({
      status: 401,
      auth: undefined,
      requiredPermission: undefined,
      path: "/api/v1/models",
      method: "POST",
    })
  })

  test("a 401 from an expired session writes exactly one denial and never echoes the session id", async () => {
    sessionRecord = null
    const request = makeApiRequest({ cookie: true })
    const denied = await captureDenial(() => requireAuth(request))

    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ error: { message: "Session expired or invalid" } })
    expect(JSON.stringify(denied.body)).not.toContain(SESSION_ID)

    expect(denialCalls.length).toBe(1)
    expect(denialCalls[0]!.status).toBe(401)
    expect(denialCalls[0]!.auth).toBeUndefined()
  })

  test("a 401 from an unusable bearer token writes exactly one denial and never echoes the token", async () => {
    const request = makeApiRequest({ bearer: true })
    const denied = await captureDenial(() => requireAuth(request))

    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ error: { message: "Authentication failed" } })
    expect(JSON.stringify(denied.body)).not.toContain(BEARER_TOKEN)

    expect(denialCalls.length).toBe(1)
    expect(denialCalls[0]!.status).toBe(401)
  })

  test("a 403 from an insufficient role writes exactly one denial naming the actor", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { viewer: true } }]

    const request = makeApiRequest({ method: "DELETE", path: "/api/v1/roles/abc", cookie: true })
    const denied = await captureDenial(() => requireRole(request, "manage_platform"))

    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({
      error: { message: "Insufficient permissions", details: { permission: "manage_platform" } },
    })

    expect(denialCalls.length).toBe(1)
    expect(denialCalls[0]!.status).toBe(403)
    expect(denialCalls[0]!.requiredPermission).toBe("manage_platform")
    expect(denialCalls[0]!.auth).toEqual({
      tenantId: TENANT_ID,
      userId: USER_ID,
      email: "denied@example.com",
      subjectSpace: "entra",
    })
    expect(denialCalls[0]!.path).toBe("/api/v1/roles/abc")
    expect(denialCalls[0]!.method).toBe("DELETE")
  })

  test("a 401 reaching requireRole writes exactly one denial, not two", async () => {
    const request = makeApiRequest()
    const denied = await captureDenial(() => requireRole(request, "manage_platform"))

    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ error: { message: "Missing or invalid authentication" } })
    expect(denialCalls.length).toBe(1)
    expect(denialCalls[0]!.status).toBe(401)
    expect(denialCalls[0]!.requiredPermission).toBeUndefined()
  })

  test("a permitted request writes no denial row", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { console_access: true, manage_platform: true } }]

    const auth = await requireRole(makeApiRequest({ cookie: true }), "manage_platform")

    expect(auth.tenantId).toBe(TENANT_ID)
    expect(auth.userId).toBe(USER_ID)
    expect(denialCalls.length).toBe(0)
  })

  test("accepts any one of several listed permissions", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { console_access: true, view_configuration: true } }]

    const auth = await requireRole(makeApiRequest({ cookie: true }), ["manage_ai", "view_configuration"])

    expect(auth.userId).toBe(USER_ID)
    expect(denialCalls.length).toBe(0)
  })

  test("names every listed permission when none is held", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { view_audit_trail: true } }]

    const denied = await captureDenial(() =>
      requireRole(makeApiRequest({ cookie: true }), ["manage_ai", "view_configuration"]),
    )

    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({ error: { details: { permission: "manage_ai | view_configuration" } } })
    expect(denialCalls[0]!.requiredPermission).toBe("manage_ai | view_configuration")
  })

  test("refuses a role carrying the permission without console_access, for any credential", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { manage_platform: true } }]

    const denied = await captureDenial(() => requireRole(makeApiRequest({ cookie: true }), "manage_platform"))

    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({
      error: { code: "console_access_required", details: { permission: "manage_platform" } },
    })
    expect(denialCalls).toHaveLength(1)
    expect(denialCalls[0]!.requiredPermission).toBe("manage_platform")
  })

  test("merges console_access and the permission across separate roles", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { console_access: true } }, { permissions: { manage_ai: true } }]

    const auth = await requireRole(makeApiRequest({ cookie: true }), "manage_ai")

    expect(auth.userId).toBe(USER_ID)
  })

  test("no longer treats the retired admin flag as a permission", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { admin: true } }]

    const denied = await captureDenial(() => requireRole(makeApiRequest({ cookie: true }), "manage_platform"))

    expect(denied.status).toBe(403)
  })

  test("an authenticated request that passes requireAuth writes no denial row", async () => {
    sessionRecord = makeAuthenticatedSession()
    await requireAuth(makeApiRequest({ cookie: true }))
    expect(denialCalls.length).toBe(0)
  })

  test("a failing audit write still denies a 403 (denials must never fail open)", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { viewer: true } }]
    auditThrows = true

    const denied = await captureDenial(() => requireRole(makeApiRequest({ cookie: true }), "manage_platform"))

    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({
      error: { message: "Insufficient permissions", details: { permission: "manage_platform" } },
    })
  })

  test("a failing audit write still denies a 401 (denials must never fail open)", async () => {
    auditThrows = true
    const denied = await captureDenial(() => requireAuth(makeApiRequest()))

    expect(denied.status).toBe(401)
    expect(denied.body).toMatchObject({ error: { message: "Missing or invalid authentication" } })
  })

  test("repeated denials write one row each so probing is visible in the trail", async () => {
    await captureDenial(() => requireAuth(makeApiRequest({ path: "/api/v1/roles" })))
    await captureDenial(() => requireAuth(makeApiRequest({ path: "/api/v1/users" })))
    await captureDenial(() => requireAuth(makeApiRequest({ path: "/api/v1/models" })))

    expect(denialCalls.length).toBe(3)
    expect(denialCalls.map((call) => call.path)).toEqual(["/api/v1/roles", "/api/v1/users", "/api/v1/models"])
  })

  test("the denial payload carries no credential material from the request", async () => {
    sessionRecord = makeAuthenticatedSession()
    matchedRoles = [{ permissions: { viewer: true } }]

    await captureDenial(() => requireRole(makeApiRequest({ cookie: true }), "manage_platform"))
    await captureDenial(() => requireAuth(makeApiRequest({ bearer: true })))

    const serialized = JSON.stringify(denialCalls)
    expect(serialized).not.toContain(BEARER_TOKEN)
    expect(serialized).not.toContain(SESSION_ID)
    expect(serialized).not.toContain("idpToken")
    expect(serialized).not.toContain("refreshToken")
  })
})

function eightCharacterWindows(value: string): string[] {
  return Array.from({ length: Math.max(0, value.length - 7) }, (_, index) => value.slice(index, index + 8))
}

describe("session and bearer identifiers in logs", () => {
  beforeEach(() => {
    loggedEntries.length = 0
    denialCalls.length = 0
    sessionRecord = null
    matchedRoles = []
    auditThrows = false
    authMode = "sso"
    provisionedTenantId = TENANT_ID
    ensureUserThrows = false
  })

  test("session logs carry a keyed fingerprint, never any 8-character piece of the session id", async () => {
    sessionRecord = { ...makeAuthenticatedSession(), tenantId: "b0000000-0000-1000-8000-000000000009" }
    ensureUserThrows = true
    await requireAuth(makeApiRequest({ cookie: true }))
    const sessionLogs = loggedEntries.filter((entry) => entry.context && "sessionFingerprint" in entry.context)
    expect(sessionLogs.length).toBeGreaterThanOrEqual(2)
    const serialized = JSON.stringify(loggedEntries)
    for (const window of eightCharacterWindows(SESSION_ID)) expect(serialized).not.toContain(window)
    expect(serialized).not.toContain("sessionPrefix")
    for (const entry of sessionLogs) expect(String(entry.context?.sessionFingerprint)).toMatch(/^[0-9a-f]{16}$/)
  })

  test("bearer verification failures log a fingerprint of the whole token, never a piece of it", async () => {
    authMode = "local"
    await captureDenial(() => requireAuth(makeApiRequest({ bearer: true })))
    const failures = loggedEntries.filter((entry) => entry.context && "fingerprint" in entry.context)
    expect(failures.length).toBeGreaterThanOrEqual(1)
    const serialized = JSON.stringify(loggedEntries)
    for (const window of eightCharacterWindows(BEARER_TOKEN)) expect(serialized).not.toContain(window)
  })
})
