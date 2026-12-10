type Mocker = { module(specifier: string, factory: () => Record<string, unknown>): unknown }

export type Identity = {
  tenantId: string
  userId: string
  userUuid: string
  email: string
  displayName: string
  isOwner: boolean
  mustChangePassword: boolean
  credentialVersion: number
  temporaryPasswordExpired?: boolean
}

export const MEMBER: Identity = {
  tenantId: "tenant",
  userId: "local:member@corp.example",
  userUuid: "11111111-1111-4111-8111-111111111111",
  email: "member@corp.example",
  displayName: "Member",
  isOwner: false,
  mustChangePassword: false,
  credentialVersion: 3,
}

export const PASSWORD = "correct horse battery staple"
export const NEW_PASSWORD = "a brand new passphrase 42"
export const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
export const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

type Entry = { value: string; expiresAt: number }

export const state = {
  authMode: "local" as "local" | "sso",
  identity: MEMBER as Identity | null,
  resolved: MEMBER as Identity | null,
  locked: false,
  rateLimited: false,
  suspended: false,
  verifyCalls: 0,
  lockoutFailures: 0,
  lockoutClears: 0,
  audits: [] as Array<{ event: string; details: Record<string, unknown> }>,
  auditLogs: [] as Array<Record<string, unknown>>,
  changes: [] as Array<Record<string, unknown>>,
  changeError: null as ApiError | null,
  redis: new Map<string, Entry>(),
  ttls: [] as number[],
  now: Date.now(),
}

export function resetState(): void {
  state.authMode = "local"
  state.identity = MEMBER
  state.resolved = MEMBER
  state.locked = false
  state.rateLimited = false
  state.suspended = false
  state.verifyCalls = 0
  state.lockoutFailures = 0
  state.lockoutClears = 0
  state.audits = []
  state.auditLogs = []
  state.changes = []
  state.changeError = null
  state.redis = new Map()
  state.ttls = []
  state.now = Date.now()
}

export function policyRejection(message: string): ApiError {
  return new ApiError(400, "The request is not valid", "invalid_request", {
    issues: [{ path: "newPassword", message }],
  })
}

export function rateLimitRejection(): ApiError {
  return new ApiError(429, "Too many attempts. Wait a few minutes and try again.", "rate_limited")
}

function live(key: string): Entry | undefined {
  const entry = state.redis.get(key)
  if (!entry || entry.expiresAt <= state.now) return undefined
  return entry
}

const fakeRedis = {
  async set(key: string, value: string, _mode: string, ttl: number) {
    state.ttls.push(ttl)
    state.redis.set(key, { value, expiresAt: state.now + ttl * 1000 })
    return "OK"
  },
  async getdel(key: string) {
    const entry = live(key)
    state.redis.delete(key)
    return entry?.value ?? null
  },
  async ttl(key: string) {
    const entry = live(key)
    return entry ? Math.ceil((entry.expiresAt - state.now) / 1000) : -2
  },
}

export function installChallengeMocks(mocker: Mocker): void {
  mocker.module("#lib/server/auth-mode.ts", () => ({
    resolveAuthMode: () => state.authMode,
    assertLocalAuthAllowed: () => undefined,
  }))
  mocker.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => fakeRedis }))
  mocker.module("#lib/server/api-utils.ts", () => ({ ApiError }))
  mocker.module("#lib/server/local-admin.ts", () => ({
    LocalAdmin: {
      verifyLogin: async (input: { email: string; password: string }) => {
        state.verifyCalls += 1
        return state.identity && input.password === PASSWORD ? state.identity : null
      },
      resolveLocalUser: async () => state.resolved,
    },
  }))
  mocker.module("#lib/server/rate-limiters.ts", () => ({
    appSignInAttempt: async () => (state.rateLimited ? { allowed: false, retryAfterSeconds: 42 } : { allowed: true }),
  }))
  mocker.module("#lib/server/rate-limiters-lockout.ts", () => ({
    AccountLockout: {
      isLocked: async () => state.locked,
      recordFailure: async () => {
        state.lockoutFailures += 1
        return { locked: false }
      },
      clearFailures: async () => {
        state.lockoutClears += 1
      },
    },
  }))
  mocker.module("#lib/server/account-suspension.ts", () => ({
    assertCallerNotSuspended: async () => {
      if (state.suspended) throw new ApiError(403, "suspended", "account_suspended")
    },
  }))
  mocker.module("#lib/server/auth.ts", () => ({
    auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
      state.audits.push({ event, details })
    },
  }))
  mocker.module("#lib/server/audit.ts", () => ({
    auditLog: async (_auth: unknown, _request: Request, _status: number, options: Record<string, unknown>) => {
      state.auditLogs.push(options)
    },
  }))
  mocker.module("#lib/server/audit-auth-failure-sampling-username.ts", () => ({
    attemptedUsernameHash: async () => `hmac-sha256:v1:${"0".repeat(64)}`,
  }))
  mocker.module("#lib/server/local-password-change.ts", () => ({
    LocalPasswordChange: {
      apply: async (input: Record<string, unknown>) => {
        state.changes.push(input)
        if (state.changeError) throw state.changeError
        return {
          credentials: { credentialVersion: 4, tokensValidAfter: null },
          revoked: { sessionsRevoked: 1, refreshTokensRevoked: 2 },
        }
      },
    },
  }))
}

type Handler = (args: { request: Request }) => Promise<Response>

let handler: Handler | null = null

export async function loadChallengeRoute(): Promise<void> {
  const route = await import("./+server")
  handler = route.POST as unknown as Handler
}

export function challengeRequest(fields: Record<string, string>, headers: Record<string, string> = {}): Request {
  return new Request("https://console.test/api/oidc/authorize-challenge", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  })
}

export function passwordStep(overrides: Record<string, string> = {}): Request {
  return challengeRequest({
    client_id: "ellmgate-tui",
    response_type: "code",
    scope: "openid email",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    username: "Member@corp.example",
    password: PASSWORD,
    ...overrides,
  })
}

export function changeStep(authSession: string, overrides: Record<string, string> = {}): Request {
  return challengeRequest({
    client_id: "ellmgate-tui",
    response_type: "code",
    scope: "openid email",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    auth_session: authSession,
    new_password: NEW_PASSWORD,
    ...overrides,
  })
}

export async function invoke(request: Request): Promise<Response> {
  if (!handler) throw new Error("the challenge route is not loaded")
  return handler({ request })
}

export function storedCodes(): Array<Record<string, unknown>> {
  return [...state.redis.entries()]
    .filter(([key]) => key.startsWith("oidc:code:"))
    .map(([, entry]) => JSON.parse(entry.value) as Record<string, unknown>)
}
