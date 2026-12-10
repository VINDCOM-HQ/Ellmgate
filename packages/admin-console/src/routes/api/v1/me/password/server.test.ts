import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "99990000-0000-4000-8000-000000000009"
const USER_UUID = "55550000-0000-4000-8000-000000000005"
const EMAIL = "member@corp.example"
const LOCAL_SUBJECT = `local:${EMAIL}`
const CSRF_TOKEN = "c".repeat(64)
const ADMIN_ORIGIN = "http://localhost"
const SESSION_HEADERS = { origin: ADMIN_ORIGIN, cookie: "__Host-session=opaque", "x-csrf-token": CSRF_TOKEN }
const BEARER_HEADERS = { authorization: "Bearer community-token" }
const CURRENT_PASSWORD = "violet kettle harbour 47"
const NEW_PASSWORD = "Tr0ub4dor&3-new-password"

type AuditCall = {
  resource?: string
  resourceId?: string
  action?: string
  forceLog?: boolean
  details?: Record<string, unknown>
}
type Caller = "session" | "bearer"

const state = {
  authMode: "local",
  authenticated: true,
  caller: "session" as Caller,
  identityFound: true,
  mustChangePassword: false,
  currentOk: true,
  revokeFails: false,
  identityVersion: 4,
  authVersion: 4 as number | undefined,
  setPasswordConflict: false,
  refreshRevokeFails: false,
  rateLimitAllowed: true,
  temporaryPassword: "Temp-issued-by-admin-2026",
}
const TOKENS_VALID_AFTER = new Date("2026-10-22T05:00:01.000Z")
const CREDENTIAL_VERSION = 5
const PASSWORD_CHANGE = { v: 1, fields: ["password"], masked: ["password"] }
const audits: AuditCall[] = []
const setPasswordCalls: {
  userUuid: string
  newPassword: string
  email?: string
  expectedCredentialVersion: number
}[] = []
const resolveCalls: { tenantId: string; userId: string }[] = []
const revokeCalls: { tenantId: string; userId: string }[] = []
const refreshRevokeCalls: { tenantId: string; subject: string }[] = []
const verifyCalls: { userUuid: string }[] = []
const rateLimitCalls: { ip: string; username: string }[] = []
const clearedCookies: number[] = []

mock.module("#db", () => ({ db: () => ({}) }))

mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => state.authMode }))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Unauthorized")
    return {
      tenantId: TENANT,
      userId: LOCAL_SUBJECT,
      email: EMAIL,
      roles: [],
      session: state.caller === "session" ? { id: "s".repeat(64), csrfToken: CSRF_TOKEN } : null,
      ...(state.authVersion === undefined ? {} : { credentialVersion: state.authVersion }),
    }
  },
  constantTimeEqual: (a: string, b: string) => a === b,
}))

mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    resolveLocalUser: async (input: { tenantId: string; userId: string }) => {
      resolveCalls.push(input)
      if (!state.identityFound || input.tenantId !== TENANT || input.userId !== LOCAL_SUBJECT) return null
      return {
        tenantId: TENANT,
        userId: LOCAL_SUBJECT,
        userUuid: USER_UUID,
        email: EMAIL,
        displayName: "member",
        isOwner: false,
        mustChangePassword: state.mustChangePassword,
        credentialVersion: state.identityVersion,
      }
    },
    verifyCurrentPassword: async (input: { userUuid: string; password: string }) => {
      verifyCalls.push({ userUuid: input.userUuid })
      if (state.mustChangePassword) return input.password === state.temporaryPassword
      return state.currentOk
    },
    setPassword: async (input: {
      userUuid: string
      newPassword: string
      email?: string
      expectedCredentialVersion: number
    }) => {
      if (state.setPasswordConflict) {
        throw new ApiError(409, "Your password was changed in another session. Sign in again.", "credential_conflict")
      }
      setPasswordCalls.push(input)
      return { credentialVersion: CREDENTIAL_VERSION, tokensValidAfter: TOKENS_VALID_AFTER }
    },
  },
}))

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    revokeAllForUser: async (tenantId: string, userId: string) => {
      if (state.revokeFails) throw new Error("redis unavailable")
      revokeCalls.push({ tenantId, userId })
      return 1
    },
  },
}))

mock.module("#lib/server/oidc-authz.ts", () => ({
  revokeRefreshTokensForUser: async (tenantId: string, subject: string) => {
    if (state.refreshRevokeFails) throw new Error("redis unavailable")
    refreshRevokeCalls.push({ tenantId, subject })
    return subject === USER_UUID ? 3 : 0
  },
}))

mock.module("#lib/server/rate-limiters.ts", () => ({
  consumeChangePasswordAttempt: async (input: { ip: string; username: string }) => {
    rateLimitCalls.push(input)
    return state.rateLimitAllowed
  },
}))

mock.module("#lib/server/auth-mutation-origin.ts", () => ({
  isAllowedAuthMutationOrigin: (request: Request) => request.headers.get("Origin") === ADMIN_ORIGIN,
}))

mock.module("#lib/server/session-cookies.ts", () => ({
  clearAuthCookies: () => {
    clearedCookies.push(1)
  },
  sessionCookieFrom: (header: string | null) => ConsoleCookieNames.valueFrom(header, ConsoleCookieNames.SECURE_SESSION),
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: AuditCall) => {
    audits.push({ ...options })
  },
}))

const { PUT } = await import("./+server")

const post = (body: unknown, headers: Record<string, string> = SESSION_HEADERS, clientAddress?: string) => {
  const request = new Request("http://localhost/api/v1/me/password", {
    method: "PUT",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  if (clientAddress) bindRequestClientAddress(request, clientAddress)
  return PUT({ request, cookies: {} } as never)
}

const validBody = { currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }

beforeEach(() => {
  state.authMode = "local"
  state.authenticated = true
  state.caller = "session"
  state.identityFound = true
  state.mustChangePassword = false
  state.currentOk = true
  state.revokeFails = false
  state.identityVersion = 4
  state.authVersion = 4
  state.setPasswordConflict = false
  state.refreshRevokeFails = false
  state.rateLimitAllowed = true
  rateLimitCalls.length = 0
  audits.length = 0
  refreshRevokeCalls.length = 0
  setPasswordCalls.length = 0
  resolveCalls.length = 0
  revokeCalls.length = 0
  verifyCalls.length = 0
  clearedCookies.length = 0
})

describe("PUT /api/v1/me/password for a local member with a browser session", () => {
  it("resolves the local:<email> subject to the real user row and changes that row's password", async () => {
    const res = await post(validBody)
    expect(res.status).toBe(200)
    expect(resolveCalls).toEqual([{ tenantId: TENANT, userId: LOCAL_SUBJECT }])
    expect(verifyCalls).toEqual([{ userUuid: USER_UUID }])
    expect(setPasswordCalls).toEqual([
      { userUuid: USER_UUID, newPassword: NEW_PASSWORD, email: EMAIL, expectedCredentialVersion: 4 },
    ])
  })

  it("invalidates every session under both the console id and the local subject, and clears cookies", async () => {
    const res = await post(validBody)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { reauthenticationRequired: true } })
    expect(revokeCalls).toEqual([
      { tenantId: TENANT, userId: USER_UUID },
      { tenantId: TENANT, userId: LOCAL_SUBJECT },
    ])
    expect(clearedCookies).toHaveLength(1)
  })

  it("audits the change without recording either password", async () => {
    await post(validBody)
    expect(audits).toEqual([
      {
        resource: "user_password",
        resourceId: USER_UUID,
        action: "password.change",
        forceLog: true,
        details: {
          forcedChange: false,
          currentPasswordVerified: true,
          sessionsRevoked: 2,
          refreshTokensRevoked: 3,
          credentialVersion: CREDENTIAL_VERSION,
          tokensValidAfter: TOKENS_VALID_AFTER.toISOString(),
          change: PASSWORD_CHANGE,
        },
      },
    ])
    const serialised = JSON.stringify(audits)
    expect(serialised).not.toContain(CURRENT_PASSWORD)
    expect(serialised).not.toContain(NEW_PASSWORD)
  })

  it("marks a forced first-sign-in change and skips the current-password check", async () => {
    state.mustChangePassword = true
    expect((await post({ newPassword: NEW_PASSWORD })).status).toBe(200)
    expect(verifyCalls).toEqual([{ userUuid: USER_UUID }])
    expect(audits[0]?.details).toEqual({
      forcedChange: true,
      currentPasswordVerified: false,
      sessionsRevoked: 2,
      refreshTokensRevoked: 3,
      credentialVersion: CREDENTIAL_VERSION,
      tokensValidAfter: TOKENS_VALID_AFTER.toISOString(),
      change: PASSWORD_CHANGE,
    })
  })

  it("succeeds and audits the failure when the session index cannot be purged, because the epoch refuses those sessions", async () => {
    state.revokeFails = true
    const res = await post(validBody)
    expect(res.status).toBe(200)
    expect(setPasswordCalls).toHaveLength(1)
    expect(audits[0]?.details).toEqual({
      forcedChange: false,
      currentPasswordVerified: true,
      sessionsRevoked: 0,
      sessionRevocationFailed: true,
      refreshTokensRevoked: 3,
      credentialVersion: CREDENTIAL_VERSION,
      tokensValidAfter: TOKENS_VALID_AFTER.toISOString(),
      change: PASSWORD_CHANGE,
    })
    expect(clearedCookies).toHaveLength(1)
  })

  it("revokes every local agent refresh token issued to the user under both subjects", async () => {
    expect((await post(validBody)).status).toBe(200)
    expect(refreshRevokeCalls).toEqual([
      { tenantId: TENANT, subject: USER_UUID },
      { tenantId: TENANT, subject: LOCAL_SUBJECT },
    ])
  })

  it("still succeeds when the refresh index cannot be purged, because the credential epoch refuses them, and audits it", async () => {
    state.refreshRevokeFails = true
    const res = await post(validBody)
    expect(res.status).toBe(200)
    expect(audits[0]?.details).toEqual({
      forcedChange: false,
      currentPasswordVerified: true,
      sessionsRevoked: 2,
      refreshTokensRevoked: 0,
      refreshTokenRevocationFailed: true,
      credentialVersion: CREDENTIAL_VERSION,
      tokensValidAfter: TOKENS_VALID_AFTER.toISOString(),
      change: PASSWORD_CHANGE,
    })
  })

  it("revokes agent tokens for a pure bearer caller such as the TUI forced change", async () => {
    state.caller = "bearer"
    state.mustChangePassword = true
    expect((await post({ newPassword: NEW_PASSWORD }, BEARER_HEADERS)).status).toBe(200)
    expect(refreshRevokeCalls.map((call) => call.subject)).toContain(USER_UUID)
    expect(audits[0]?.details?.tokensValidAfter).toBe(TOKENS_VALID_AFTER.toISOString())
  })
})

describe("PUT /api/v1/me/password authentication and authorisation", () => {
  it("returns 401 for an unauthenticated caller and writes nothing", async () => {
    state.authenticated = false
    expect((await post(validBody)).status).toBe(401)
    expect(setPasswordCalls).toEqual([])
    expect(audits).toEqual([])
  })

  it("returns 403 local_accounts_disabled outside local auth mode", async () => {
    state.authMode = "oidc"
    const res = await post(validBody)
    expect(res.status).toBe(403)
    expect(res.headers.get("x-ellmgate-error-code")).toBe("local_accounts_disabled")
    expect(setPasswordCalls).toEqual([])
    expect(audits).toEqual([])
  })

  it("returns 404 when the subject is not an enabled local user of this tenant", async () => {
    state.identityFound = false
    expect((await post(validBody)).status).toBe(404)
    expect(setPasswordCalls).toEqual([])
    expect(revokeCalls).toEqual([])
    expect(refreshRevokeCalls).toEqual([])
  })

  it("refuses a body that names another user, so a caller can only ever change their own password", async () => {
    expect((await post({ ...validBody, userId: "local:someone-else@example.com" })).status).toBe(400)
    expect((await post({ ...validBody, userUuid: "33333333-3333-4333-8333-333333333333" })).status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })

  it("only ever looks the caller up in the caller's own tenant, never a foreign tenant", async () => {
    await post(validBody)
    expect(resolveCalls.every((call) => call.tenantId === TENANT)).toBe(true)
    expect(resolveCalls.some((call) => call.tenantId === FOREIGN_TENANT)).toBe(false)
  })
})

describe("PUT /api/v1/me/password CSRF", () => {
  it("returns 403 for a session caller without an x-csrf-token header", async () => {
    const res = await post(validBody, { origin: ADMIN_ORIGIN, cookie: "__Host-session=opaque" })
    expect(res.status).toBe(403)
    expect(setPasswordCalls).toEqual([])
    expect(revokeCalls).toEqual([])
  })

  it("returns 403 for a session caller with a mismatched CSRF token", async () => {
    expect((await post(validBody, { ...SESSION_HEADERS, "x-csrf-token": "d".repeat(64) })).status).toBe(403)
    expect(setPasswordCalls).toEqual([])
  })

  it("does not require a CSRF token or Origin from a pure bearer caller", async () => {
    state.caller = "bearer"
    const res = await post(validBody, BEARER_HEADERS)
    expect(res.status).toBe(200)
    expect(clearedCookies).toEqual([])
  })

  it("treats a lowercase scheme with extra whitespace as a pure bearer caller", async () => {
    state.caller = "bearer"
    const res = await post(validBody, { authorization: "bearer   community-token" })
    expect(res.status).toBe(200)
  })

  it("returns 403 for a cookie-bearing request without an Origin", async () => {
    const res = await post(validBody, { cookie: "__Host-session=opaque", "x-csrf-token": CSRF_TOKEN })
    expect(res.status).toBe(403)
    expect(setPasswordCalls).toEqual([])
  })

  it("returns 403 for a foreign or null Origin", async () => {
    expect((await post(validBody, { ...SESSION_HEADERS, origin: "https://evil.example" })).status).toBe(403)
    expect((await post(validBody, { ...SESSION_HEADERS, origin: "null" })).status).toBe(403)
    expect(setPasswordCalls).toEqual([])
  })

  it("returns 403 when a bearer header is paired with a session cookie but no Origin", async () => {
    state.caller = "bearer"
    const res = await post(validBody, { ...BEARER_HEADERS, cookie: "__Host-session=opaque" })
    expect(res.status).toBe(403)
    expect(setPasswordCalls).toEqual([])
  })

  it("returns 403 for a request with neither a credential nor an Origin before touching auth", async () => {
    state.authenticated = false
    expect((await post(validBody, {})).status).toBe(403)
  })
})

describe("PUT /api/v1/me/password input validation", () => {
  it.each([
    ["missing new password", { currentPassword: CURRENT_PASSWORD }],
    ["too short", { currentPassword: CURRENT_PASSWORD, newPassword: "short-pw" }],
    ["too long", { currentPassword: CURRENT_PASSWORD, newPassword: "x".repeat(129) }],
    ["non-string new password", { currentPassword: CURRENT_PASSWORD, newPassword: 123456789012345 }],
    ["oversized current password", { currentPassword: "x".repeat(1025), newPassword: NEW_PASSWORD }],
    [
      "new password of 129 code points",
      {
        currentPassword: CURRENT_PASSWORD,
        newPassword: Array.from({ length: 129 }, (_, i) => String.fromCodePoint(0x1f400 + i)).join(""),
      },
    ],
    ["unknown field", { ...validBody, userId: USER_UUID }],
  ])("returns 400 for %s", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })

  it("returns 400 for a malformed JSON body", async () => {
    expect((await post("{not json")).status).toBe(400)
  })

  it("requires the current password for a non-forced change", async () => {
    expect((await post({ newPassword: NEW_PASSWORD })).status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })

  it("returns 400 and writes no audit when the current password is wrong", async () => {
    state.currentOk = false
    expect((await post(validBody)).status).toBe(400)
    expect(audits).toEqual([])
    expect(setPasswordCalls).toEqual([])
    expect(revokeCalls).toEqual([])
  })

  it("rejects a new password that is the current one in another NFC form, but accepts a full-width variant", async () => {
    const composed = "café-violet-kettle-47"
    const decomposed = "café-violet-kettle-47"
    expect((await post({ currentPassword: composed, newPassword: decomposed })).status).toBe(400)
    const fullWidth = Array.from("Harbour-47-kettle", (char) =>
      char === "-" ? "－" : String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
    ).join("")
    expect(setPasswordCalls).toEqual([])
    expect((await post({ currentPassword: "Harbour-47-kettle", newPassword: fullWidth })).status).toBe(200)
    expect(setPasswordCalls).toHaveLength(1)
  })

  it("rejects reusing the current password", async () => {
    expect((await post({ currentPassword: CURRENT_PASSWORD, newPassword: CURRENT_PASSWORD })).status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })

  it.each(["password1234", "P@ssw0rd1234!", "aaaaaaaaaaaa", "abcdefghijklmn"])(
    "rejects the breached or trivially guessable password %p",
    async (newPassword) => {
      const res = await post({ currentPassword: CURRENT_PASSWORD, newPassword })
      expect(res.status).toBe(400)
      expect(setPasswordCalls).toEqual([])
    },
  )

  it("rejects a password containing the account email", async () => {
    expect((await post({ currentPassword: CURRENT_PASSWORD, newPassword: `${EMAIL}-2026!` })).status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })
})

describe("PUT /api/v1/me/password per-account guessing limit", () => {
  it("consumes a per-account attempt keyed by the caller's subject and address before checking the password", async () => {
    await post(validBody, SESSION_HEADERS, "203.0.113.9")
    expect(rateLimitCalls).toEqual([{ ip: "203.0.113.9", username: LOCAL_SUBJECT }])
  })

  it("returns 429 with a generic message and never checks the password once the limit is hit", async () => {
    state.rateLimitAllowed = false
    const res = await post(validBody)
    expect(res.status).toBe(429)
    expect(JSON.stringify(await res.json())).not.toContain("incorrect")
    expect(verifyCalls).toEqual([])
    expect(setPasswordCalls).toEqual([])
  })
})

describe("PUT /api/v1/me/password forced change", () => {
  it("refuses keeping the admin-issued temporary password as the new password", async () => {
    state.mustChangePassword = true
    const res = await post({ newPassword: state.temporaryPassword })
    expect(res.status).toBe(400)
    expect(setPasswordCalls).toEqual([])
  })

  it("accepts a forced change to a different password", async () => {
    state.mustChangePassword = true
    expect((await post({ newPassword: NEW_PASSWORD })).status).toBe(200)
    expect(setPasswordCalls).toHaveLength(1)
  })
})

describe("PUT /api/v1/me/password compare-and-swap on the credential version", () => {
  it("sets the password only if the version is still the one the caller was verified against", async () => {
    state.identityVersion = 7
    state.authVersion = 7
    expect((await post(validBody)).status).toBe(200)
    expect(setPasswordCalls[0]?.expectedCredentialVersion).toBe(7)
  })

  it("answers 409 and writes nothing when the caller's credential is older than the account's version", async () => {
    state.identityVersion = 5
    state.authVersion = 4
    const res = await post(validBody)
    expect(res.status).toBe(409)
    expect(setPasswordCalls).toEqual([])
    expect(revokeCalls).toEqual([])
    expect(audits).toEqual([])
  })

  it("treats a bearer without a version as version zero", async () => {
    state.caller = "bearer"
    state.authVersion = undefined
    state.identityVersion = 0
    expect((await post(validBody, BEARER_HEADERS)).status).toBe(200)
    state.identityVersion = 1
    expect((await post(validBody, BEARER_HEADERS)).status).toBe(409)
  })

  it("answers 409 without revoking or auditing a change when a concurrent change won the race", async () => {
    state.setPasswordConflict = true
    const res = await post(validBody)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("credential_conflict")
    expect(revokeCalls).toEqual([])
    expect(refreshRevokeCalls).toEqual([])
    expect(audits).toEqual([])
  })
})
