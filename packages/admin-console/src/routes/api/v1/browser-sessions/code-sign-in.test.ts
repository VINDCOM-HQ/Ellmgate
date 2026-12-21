import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"

class OidcLoginError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = "OidcLoginError"
    this.status = status
  }
}

let exchangeFailure: unknown = new Error("unset")
let exchangeSucceeds = false
let exchangeInputs: Record<string, unknown>[] = []
let idpConsoleAccess = true
let idpConsoleSubjects: Array<Record<string, unknown>> = []
const NONCE = "n".repeat(43)
const SIGNED_IN = {
  idpType: "oidc",
  idpToken: "token",
  idpTokenExp: 1_900_000_000,
  refreshToken: null,
  normalized: { tenantDirectoryId: "dir", userId: "u1", email: "u1@example.com", displayName: "U1", groups: [] },
}
let exchangeNormalized: Record<string, unknown> = SIGNED_IN.normalized
const realEnterpriseLoader = await import("#lib/server/enterprise-loader.ts")

const actualEnv = await import("#runtime-env")
mock.module("#lib/server/console-access.ts", () => ({
  ConsoleAccess: {
    PERMISSION: "console_access",
    REFUSAL_CODE: "console_access_denied",
    REFUSAL_MESSAGE: "This account signs in to Ellmgate apps. It has no access to the management console.",
    REFUSAL_PAGE: "/login/app-account",
    grants: (flags: Record<string, unknown>) => flags.console_access === true,
    allowed: async (subject: Record<string, unknown>) => {
      idpConsoleSubjects.push(subject)
      return idpConsoleAccess
    },
    allowedFor: async () => true,
  },
}))
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: "https://console.example" }) }))
mock.module("#lib/server/identity-provider-store.ts", () => ({ IdentityProviderStore: { ssoEnv: () => ({}) } }))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...realEnterpriseLoader,
  loadEnterpriseOidcLogin: async () => ({
    OidcLoginError,
    completeOidcCodeExchange: async (input: Record<string, unknown>) => {
      exchangeInputs.push(input)
      if (exchangeSucceeds) return { ...SIGNED_IN, normalized: exchangeNormalized }
      throw exchangeFailure
    },
  }),
}))
let ensuredUsers: Record<string, unknown>[] = []
mock.module("#lib/server/auto-provision.ts", () => ({
  ensureTenant: async () => "t",
  ensureUser: async (input: Record<string, unknown>) => {
    ensuredUsers.push(input)
    return { id: "user-row", created: false }
  },
  applyProvisioningDepartmentRules: async (input: Record<string, unknown>, user: Record<string, unknown>) => {
    rulesApplied.push({ input, user })
  },
}))
let rulesApplied: Array<{ input: Record<string, unknown>; user: Record<string, unknown> }> = []
let callerSuspended = false
let credentialsEnabled = true
let sessionsEstablished = 0
mock.module("#lib/server/session-cookies.ts", () => ({
  establishBrowserSession: async () => {
    sessionsEstablished += 1
  },
}))
mock.module("#lib/server/auth.ts", () => ({ auditAuthEvent: async () => {} }))
mock.module("#lib/server/account-suspension.ts", () => ({
  assertCallerNotSuspended: async () => {
    if (callerSuspended) throw Object.assign(new Error("suspended"), { status: 403 })
  },
}))
mock.module("#lib/server/credential-state-store.ts", () => ({
  CredentialStateStore: {
    read: async () => (credentialsEnabled ? null : { enabled: false, credentialVersion: 0, tokensValidAfter: null }),
  },
}))
mock.module("#lib/server/application-log-sink.ts", () => ({
  enqueueApplicationLog: () => {},
  drainApplicationLogs: async () => true,
}))
mock.module("#lib/server/rotating-log-file.ts", () => ({
  RotatingLogFile: class {
    async write() {}
  },
}))

mock.module("#lib/server/browser-sessions/password-sign-in.ts", () => ({
  signInWithPassword: async () => new Response(null, { status: 500 }),
}))

const { POST } = await import("./+server")
const { logger } = await import("#lib/server/server-logger.ts")

type Logged = { level: string; message: string; context?: Record<string, unknown> }
let logged: Logged[] = []
let spies: ReturnType<typeof spyOn>[] = []

beforeEach(() => {
  logged = []
  exchangeInputs = []
  ensuredUsers = []
  exchangeSucceeds = false
  exchangeNormalized = SIGNED_IN.normalized
  rulesApplied = []
  callerSuspended = false
  credentialsEnabled = true
  sessionsEstablished = 0
  spies = (["info", "warn", "error"] as const).map((level) =>
    spyOn(logger, level).mockImplementation((message: string, context?: Record<string, unknown>) => {
      logged.push({ level, message, context })
    }),
  )
})

afterEach(() => {
  for (const spy of spies) spy.mockRestore()
})

async function postToken(body: Record<string, unknown> = { code: "abc", nonce: NONCE }): Promise<Response> {
  const request = new Request("https://console.example/api/v1/browser-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant: "authorization_code", ...body }),
  })
  return POST({ request, cookies: {} } as unknown as Parameters<typeof POST>[0])
}

describe("POST /api/v1/browser-sessions authorization code failure logging", () => {
  it("logs an unexpected exchange failure at warn and still answers a generic 401", async () => {
    exchangeFailure = new TypeError("fetch failed")
    const response = await postToken()
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { message: "Authentication failed" } })
    expect(logged.map((entry) => entry.level)).toEqual(["warn"])
    expect(logged[0]?.context?.error).toBe(exchangeFailure)
  })

  it("logs an orchestration 500 at error", async () => {
    exchangeFailure = new OidcLoginError(500, "discovery unavailable")
    const response = await postToken()
    expect(response.status).toBe(500)
    expect(logged.map((entry) => entry.level)).toEqual(["error"])
  })

  it("records an expected IdP rejection at info without changing the generic answer", async () => {
    exchangeFailure = new OidcLoginError(401, "invalid_grant")
    const response = await postToken()
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { message: "Authentication failed" } })
    expect(logged.map((entry) => entry.level)).toEqual(["info"])
  })
})

describe("POST /api/v1/browser-sessions authorization code nonce binding", () => {
  it("refuses a request without the sign-in nonce before any exchange", async () => {
    const response = await postToken({ code: "abc" })
    expect(response.status).toBe(400)
    expect(exchangeInputs).toHaveLength(0)
  })

  it("refuses a nonce too short to carry 128 bits", async () => {
    const response = await postToken({ code: "abc", nonce: "short" })
    expect(response.status).toBe(400)
    expect(exchangeInputs).toHaveLength(0)
  })

  it("hands the browser's nonce to the exchange so the ID token is bound to this sign-in", async () => {
    exchangeFailure = new OidcLoginError(401, "nonce mismatch")
    const response = await postToken()
    expect(response.status).toBe(401)
    expect(exchangeInputs[0]?.nonce).toBe(NONCE)
  })
})

describe("POST /api/v1/browser-sessions authorization code success", () => {
  it("creates the browser session and answers 201 with its location", async () => {
    exchangeSucceeds = true
    const response = await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    expect(response.status).toBe(201)
    expect(response.headers.get("Location")).toBe("/api/v1/browser-sessions/current")
    expect(await response.json()).toEqual({ data: { passwordChangeRequired: false } })
    expect(sessionsEstablished).toBe(1)
    expect(ensuredUsers).toEqual([
      expect.objectContaining({ userId: "u1", interactiveSignIn: true, groupsClaimComplete: false }),
    ])
  })

  it("tells the department rules the groups claim was complete only when the provider said so", async () => {
    exchangeSucceeds = true
    exchangeNormalized = { ...SIGNED_IN.normalized, groups: [], groupsClaimComplete: true }
    const response = await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    expect(response.status).toBe(201)
    expect(ensuredUsers.at(-1)).toMatchObject({ interactiveSignIn: true, groupsClaimComplete: true })
  })

  it("applies department rules only once the person passed the account and console access checks", async () => {
    exchangeSucceeds = true
    const response = await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    expect(response.status).toBe(201)
    expect(ensuredUsers.at(-1)).toMatchObject({ deferDepartmentRules: true })
    expect(rulesApplied).toEqual([
      {
        input: { tenantId: "t", idpGroupIds: [], interactiveSignIn: true, groupsClaimComplete: false },
        user: { id: "user-row", created: false },
      },
    ])
  })

  it("applies no department rules to a person refused at sign-in", async () => {
    exchangeSucceeds = true
    idpConsoleAccess = false
    await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    idpConsoleAccess = true
    credentialsEnabled = false
    await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    credentialsEnabled = true
    callerSuspended = true
    await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE }).catch(() => null)
    expect(sessionsEstablished).toBe(0)
    expect(rulesApplied).toEqual([])
  })

  it("refuses an identity provider user whose roles carry no console_access, with no session", async () => {
    exchangeSucceeds = true
    idpConsoleAccess = false
    idpConsoleSubjects = []
    const response = await postToken({ code: "abc", codeVerifier: "v".repeat(43), nonce: NONCE })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("console_access_denied")
    expect(sessionsEstablished).toBe(0)
    expect(idpConsoleSubjects).toEqual([{ tenantId: "t", userId: "u1", roles: [] }])
    idpConsoleAccess = true
  })

  it("refuses an unknown member in the body before any exchange", async () => {
    const response = await postToken({ code: "abc", nonce: NONCE, redirectUri: "https://evil.example" })
    expect(response.status).toBe(400)
    expect(exchangeInputs).toHaveLength(0)
  })
})
