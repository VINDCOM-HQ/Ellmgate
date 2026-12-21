import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const FINGERPRINT_KEY: AuditFingerprint.Key = { version: 1, material: new Uint8Array(32).fill(9) }

let authMode: "oidc" | "local" = "local"
let identity: Record<string, unknown> | null = null
let breakGlassCalls = 0

mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => authMode }))
let consoleAccessGranted = true
let consoleAccessSubjects: Array<Record<string, unknown>> = []
mock.module("#lib/server/console-access.ts", () => ({
  ConsoleAccess: {
    REFUSAL_CODE: "console_access_denied",
    REFUSAL_MESSAGE: "This account signs in to Ellmgate apps. It has no access to the management console.",
    allowed: async (subject: Record<string, unknown>) => {
      consoleAccessSubjects.push(subject)
      return consoleAccessGranted
    },
  },
}))
let verifiedEmails: string[] = []
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    verifyLogin: async (input: { email: string }) => {
      verifiedEmails.push(input.email)
      return identity
    },
  },
}))
let rateLimitAllows = true
let rateLimitRetryAfterSeconds = 217
let rateLimitCalls: Array<{ ip: string; username: string }> = []
mock.module("#lib/server/rate-limiters.ts", () => ({
  appSignInAttempt: async (input: { ip: string; username: string }) => {
    rateLimitCalls.push(input)
    return rateLimitAllows ? { allowed: true } : { allowed: false, retryAfterSeconds: rateLimitRetryAfterSeconds }
  },
}))
mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => null }))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
}))
let dummyHashes = 0
mock.module("#lib/server/local-auth.ts", () => ({
  LocalAuth: {
    MAX_PASSWORD_LENGTH: 128,
    MAX_PASSWORD_INPUT_LENGTH: 1024,
    LOCAL_ADMIN_GROUP: ReservedGroups.LOCAL_ADMIN_GROUP,
    matchPassword: async (stored: unknown) => {
      if (stored === null) dummyHashes += 1
      return false
    },
  },
}))
let sessionsEstablished = 0
let sessionParams: Array<Record<string, unknown>> = []
mock.module("#lib/server/session-cookies.ts", () => ({
  establishBrowserSession: async (params: Record<string, unknown>) => {
    sessionsEstablished += 1
    sessionParams.push(params)
  },
}))
let suspended = false
mock.module("#lib/server/account-suspension.ts", () => ({
  assertCallerNotSuspended: async () => {
    if (suspended) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "Your account has been suspended by your organisation.", "account_suspended")
    }
  },
}))
let authEvents: Array<{ event: string; details: Record<string, unknown> }> = []
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    authEvents.push({ event, details })
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLogOwnerBreakGlass: async () => {
    breakGlassCalls += 1
  },
}))
mock.module("#lib/server/audit-auth-failure-sampling-username.ts", () => ({
  attemptedUsernameHash: async (username: string) => AuditFingerprint.username(FINGERPRINT_KEY, username),
}))
mock.module("#lib/server/browser-sessions/code-sign-in.ts", () => ({
  signInWithCode: async () => new Response(null, { status: 500 }),
}))

const { POST } = await import("./+server")


const OWNER = {
  tenantId: "t1",
  userId: "local:owner",
  userUuid: "u-owner",
  email: "owner@example.com",
  displayName: "Owner",
  isOwner: true,
  mustChangePassword: false,
}
const NON_OWNER = { ...OWNER, userId: "local:bob", userUuid: "u-bob", email: "bob@example.com", isOwner: false }

function call(email = "owner@example.com", clientAddress?: string) {
  const request = new Request("http://localhost/api/v1/browser-sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant: "password", email, password: "correct-horse-battery-staple" }),
  })
  if (clientAddress) bindRequestClientAddress(request, clientAddress)
  return POST({
    request,
    cookies: {} as never,
  } as never)
}

describe("POST /api/v1/browser-sessions with the password grant", () => {
  beforeEach(() => {
    authMode = "local"
    identity = OWNER
    breakGlassCalls = 0
    suspended = false
    sessionsEstablished = 0
    sessionParams = []
    authEvents = []
    verifiedEmails = []
    rateLimitAllows = true
    rateLimitCalls = []
    consoleAccessGranted = true
    consoleAccessSubjects = []
  })

  it("refuses a user without console_access with the fixed message, no session and an audit naming only the user id", async () => {
    identity = NON_OWNER
    consoleAccessGranted = false
    const res = await call("bob@example.com", "203.0.113.9")
    expect(res.status).toBe(403)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("console_access_denied")
    expect(body.error.message).toBe(
      "This account signs in to Ellmgate apps. It has no access to the management console.",
    )
    expect(sessionsEstablished).toBe(0)
    expect(consoleAccessSubjects).toEqual([{ tenantId: "t1", userId: "local:bob", roles: [] }])
    expect(authEvents).toEqual([
      {
        event: "auth_failure",
        details: {
          tenantId: "t1",
          userId: "u-bob",
          subjectSpace: "console",
          reason: "console_access_denied",
          ip: "203.0.113.9",
          path: "/api/v1/browser-sessions",
        },
      },
    ])
    expect(JSON.stringify(authEvents)).not.toContain("bob@example.com")
  })

  it("refuses the owner too when no role grants console_access, because only the permission opens the console", async () => {
    identity = OWNER
    consoleAccessGranted = false
    const res = await call()
    expect(res.status).toBe(403)
    expect(sessionsEstablished).toBe(0)
    expect(consoleAccessSubjects[0]).toMatchObject({ roles: [ReservedGroups.LOCAL_ADMIN_GROUP] })
  })

  it("signs a user with a temporary password into a restricted session and says so", async () => {
    identity = { ...NON_OWNER, mustChangePassword: true }
    const res = await call()
    expect(res.status).toBe(201)
    expect(res.headers.get("Location")).toBe("/api/v1/browser-sessions/current")
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(await res.json()).toEqual({ data: { passwordChangeRequired: true } })
    expect(sessionParams[0]).toMatchObject({ passwordChangeRequired: true })
  })

  it("gives a normal sign-in an unrestricted session", async () => {
    identity = NON_OWNER
    const res = await call()
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ data: { passwordChangeRequired: false } })
    expect(sessionParams[0]?.passwordChangeRequired).toBe(false)
  })

  it("refuses and audits an expired temporary password without creating a session", async () => {
    identity = { ...NON_OWNER, mustChangePassword: true, temporaryPasswordExpired: true }
    const res = await call()
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("temporary_password_expired")
    expect(sessionsEstablished).toBe(0)
    expect(authEvents).toEqual([
      {
        event: "auth_failure",
        details: {
          reason: "temporary_password_expired",
          tenantId: "t1",
          userId: "local:bob",
          subjectSpace: "idp",
          email: "bob@example.com",
          ip: "unknown",
        },
      },
    ])
  })

  it("refuses a suspended user with account_suspended and creates no session", async () => {
    identity = NON_OWNER
    suspended = true
    const res = await call()
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("account_suspended")
    expect(sessionsEstablished).toBe(0)
  })

  it("allows any valid local user in local mode without a break-glass event", async () => {
    identity = NON_OWNER
    const res = await call()
    expect(res.status).toBe(201)
    expect(breakGlassCalls).toBe(0)
  })

  it("rejects a non-owner local login when an identity provider is configured", async () => {
    authMode = "oidc"
    identity = NON_OWNER
    const res = await call()
    expect(res.status).toBe(403)
    expect(breakGlassCalls).toBe(0)
  })

  it("allows the owner as break-glass in oidc mode and records the event", async () => {
    authMode = "oidc"
    identity = OWNER
    const res = await call()
    expect(res.status).toBe(201)
    expect(breakGlassCalls).toBe(1)
  })

  it("returns 401 for invalid credentials", async () => {
    identity = null
    const res = await call()
    expect(res.status).toBe(401)
  })

  it("audits a wrong password with a keyed username fingerprint, the client address and a reason", async () => {
    identity = null
    const email = "Wrong.Password@Example.com"
    const res = await call(email, "198.51.100.4")
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { message: "Invalid credentials" } })
    expect(authEvents).toEqual([
      {
        event: "auth_failure",
        details: {
          reason: "invalid_credentials",
          ip: "198.51.100.4",
          usernameHash: AuditFingerprint.username(FINGERPRINT_KEY, "wrong.password@example.com"),
          path: "/api/v1/browser-sessions",
        },
      },
    ])
    expect(JSON.stringify(authEvents)).not.toContain("wrong.password")
    expect(JSON.stringify(authEvents)).not.toContain("correct-horse")
  })

  it("applies the per-user and per-address password limiter", async () => {
    identity = NON_OWNER
    await call("Bob@Example.com", "198.51.100.9")
    expect(rateLimitCalls).toEqual([{ ip: "198.51.100.9", username: "bob@example.com" }])
  })

  it("refuses a rate-limited attempt before checking the password and audits it", async () => {
    rateLimitAllows = false
    const res = await call("limited@example.com")
    expect(res.status).toBe(429)
    expect(verifiedEmails).toEqual([])
    expect(authEvents.map((entry) => entry.details.reason)).toEqual(["rate_limited"])
  })

  it("answers its limit with the time left in the window, not the generic Retry-After", async () => {
    rateLimitAllows = false
    rateLimitRetryAfterSeconds = 217
    const res = await call("limited@example.com")
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("217")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toMatchObject({ error: { status: 429, retryAfterSeconds: 217 } })
    rateLimitRetryAfterSeconds = 1
    expect((await call("limited@example.com")).headers.get("retry-after")).toBe("1")
  })

  it("locks the account after ten failures; the 11th attempt gets the generic 401 and is audited", async () => {
    identity = null
    const email = `lockout-${crypto.randomUUID()}@example.com`
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await call(email)).status).toBe(401)
    }
    expect(authEvents.filter((entry) => entry.details.reason === "account_locked")).toHaveLength(1)
    authEvents = []
    verifiedEmails = []
    identity = NON_OWNER
    const eleventh = await call(email)
    expect(eleventh.status).toBe(401)
    expect(await eleventh.json()).toMatchObject({ error: { message: "Invalid credentials" } })
    expect(verifiedEmails).toEqual([])
    expect(sessionsEstablished).toBe(0)
    expect(authEvents.map((entry) => entry.details.reason)).toEqual(["account_locked_attempt"])
  })

  it("a locked attempt still spends a dummy password hash so its timing matches a real check", async () => {
    identity = null
    const email = `timing-${crypto.randomUUID()}@example.com`
    for (let attempt = 0; attempt < 10; attempt += 1) await call(email, "198.51.100.30")
    dummyHashes = 0
    expect((await call(email, "198.51.100.30")).status).toBe(401)
    expect(dummyHashes).toBe(1)
  })

  it("a successful sign-in clears earlier failures", async () => {
    const email = `recovers-${crypto.randomUUID()}@example.com`
    identity = null
    for (let attempt = 0; attempt < 9; attempt += 1) await call(email)
    identity = NON_OWNER
    expect((await call(email)).status).toBe(201)
    identity = null
    for (let attempt = 0; attempt < 9; attempt += 1) await call(email)
    identity = NON_OWNER
    expect((await call(email)).status).toBe(201)
  })
})

afterAll(() => {
  mock.restore()
})

describe("POST /api/v1/browser-sessions request posture", () => {
  beforeEach(() => {
    authMode = "local"
    identity = OWNER
    sessionsEstablished = 0
    verifiedEmails = []
    rateLimitAllows = true
    rateLimitCalls = []
  })

  function raw(body: string, contentType: string) {
    return POST({
      request: new Request("http://localhost/api/v1/browser-sessions", {
        method: "POST",
        headers: { "content-type": contentType },
        body,
      }),
      cookies: {} as never,
    } as never)
  }

  it("is exempt from the session CSRF token because it runs before a session exists", () => {
    expect(requiresCsrfCheck("/api/v1/browser-sessions", "POST")).toBe(false)
  })

  it("refuses a cross-site form post that is not JSON with 415 and creates no session", async () => {
    const formPost = await raw(
      "grant=password&email=owner%40example.com&password=x",
      "application/x-www-form-urlencoded",
    )
    expect(formPost.status).toBe(415)
    const plainPost = await raw(
      JSON.stringify({ grant: "password", email: "owner@example.com", password: "x" }),
      "text/plain",
    )
    expect(plainPost.status).toBe(415)
    expect(sessionsEstablished).toBe(0)
    expect(verifiedEmails).toEqual([])
  })

  it("answers 400 to a malformed sign-in body before any credential check", async () => {
    for (const body of [
      {},
      { email: "owner@example.com", password: "pw" },
      { grant: "password", email: "owner@example.com" },
      { grant: "password", email: "x", password: "pw" },
      { grant: "password", email: "a".repeat(321), password: "pw" },
      { grant: "password", email: "owner@example.com", password: "" },
      { grant: "password", email: "owner@example.com", password: "pw", extra: true },
      { grant: "client_credentials", email: "owner@example.com", password: "pw" },
    ]) {
      expect((await raw(JSON.stringify(body), "application/json")).status).toBe(400)
    }
    expect((await raw("{not json", "application/json")).status).toBe(400)
    expect(verifiedEmails).toEqual([])
    expect(rateLimitCalls).toEqual([])
    expect(sessionsEstablished).toBe(0)
  })
})
