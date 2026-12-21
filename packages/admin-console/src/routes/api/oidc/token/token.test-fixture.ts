type Mocker = { module(specifier: string, factory: () => Record<string, unknown>): unknown }

type CredentialState = { credentialVersion: number; tokensValidAfter: Date | null; enabled: boolean }

export const harness = {
  authMode: "local" as "local" | "sso",
  authCode: null as Record<string, unknown> | null,
  refreshGrant: null as Record<string, unknown> | null,
  storedRefresh: [] as Array<Record<string, unknown>>,
  accessCalls: [] as Array<Record<string, unknown>>,
  idCalls: [] as Array<Record<string, unknown>>,
  auditCalls: [] as Array<{ event: string; details: Record<string, unknown> }>,
  accountStanding: "active" as "active" | "refused" | "password_change_required",
  standingCalls: [] as Array<{ tenantId: string; userId: string }>,
  credentialStates: new Map<string, CredentialState>(),
  epochReads: [] as Array<{ tenantId: string; subject: string }>,
  signInRecords: [] as Array<Record<string, unknown>>,
  pkceValid: true,
  replayChecks: [] as string[],
  refreshReplayChecks: [] as string[],
  principalIsOwner: false,
}

export function resetHarness(): void {
  harness.authMode = "local"
  harness.authCode = null
  harness.refreshGrant = null
  harness.storedRefresh = []
  harness.accessCalls = []
  harness.idCalls = []
  harness.auditCalls = []
  harness.accountStanding = "active"
  harness.standingCalls = []
  harness.credentialStates = new Map()
  harness.epochReads = []
  harness.signInRecords = []
  harness.pkceValid = true
  harness.replayChecks = []
  harness.refreshReplayChecks = []
  harness.principalIsOwner = false
}

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function installTokenMocks(mocker: Mocker): Promise<void> {
  const actualTokens = await import("#lib/server/local-issuer-tokens.ts")
  const actualEnv = await import("#runtime-env")
  mocker.module("#lib/server/auth-mode.ts", () => ({
    resolveAuthMode: () => harness.authMode,
    assertLocalAuthAllowed: () => undefined,
  }))

  mocker.module("#lib/server/license-enforcement.ts", () => ({
    getEffectiveLicense: async () => ({ tier: "community" }),
  }))

  mocker.module("#lib/server/api-utils.ts", () => ({ ApiError }))

  mocker.module("#lib/server/principal-subject.ts", () => ({
    resolveIdpSubjectForPrincipal: async () => null,
    resolveCallerPrincipal: async () => ({ subjectId: null, isOwner: harness.principalIsOwner }),
  }))

  mocker.module("#lib/server/downstream-session.ts", () => ({
    getDownstreamSessionTimeouts: async () => ({ idleTimeoutMinutes: 0, absoluteTimeoutHours: 0 }),
    resolveDownstreamTokenLifetimes: () => ({ idTokenTtlSeconds: 900, refreshTtlSeconds: 86_400 }),
  }))

  mocker.module("#lib/server/oidc-authz.ts", () => ({
    consumeAuthCode: async () => harness.authCode,
    consumeRefreshToken: async () => harness.refreshGrant,
    storeRefreshToken: async (_token: string, data: Record<string, unknown>) => {
      harness.storedRefresh.push(data)
    },
    verifyPkceS256: () => harness.pkceValid,
    generateOpaqueToken: () => "opaque-refresh-token",
  }))

  mocker.module("#lib/server/local-issuer-tokens.ts", () => ({
    LocalTokens: {
      ...actualTokens.LocalTokens,
      issueAccessToken: async (input: Record<string, unknown>) => {
        harness.accessCalls.push(input)
        return { token: "access.jwt.token", expiresAt: 0 }
      },
      issueIdToken: async (input: Record<string, unknown>) => {
        harness.idCalls.push(input)
        return { token: "id.jwt.token", expiresAt: 0 }
      },
    },
  }))

  mocker.module("#lib/server/authorization-code-replay.ts", () => ({
    AuthorizationCodeReplay: {
      respond: async (code: string) => {
        harness.replayChecks.push(code)
        return false
      },
    },
  }))

  mocker.module("#lib/server/refresh-token-replay.ts", () => ({
    RefreshTokenReplay: {
      respond: async (token: string) => {
        harness.refreshReplayChecks.push(token)
        return false
      },
    },
  }))

  mocker.module("#lib/server/local-admin.ts", () => ({
    LocalAdmin: {
      accountStanding: async (input: { tenantId: string; userId: string }) => {
        harness.standingCalls.push(input)
        return harness.accountStanding
      },
    },
  }))

  mocker.module("#lib/server/credential-state-store.ts", () => ({
    CredentialStateStore: {
      read: async (tenantId: string, subject: string) => {
        harness.epochReads.push({ tenantId, subject })
        return (
          harness.credentialStates.get(`${tenantId}:${subject}`) ?? {
            credentialVersion: 0,
            tokensValidAfter: null,
            enabled: true,
          }
        )
      },
    },
  }))

  mocker.module("#lib/server/interactive-sign-in.ts", () => ({
    recordInteractiveSignIn: async (input: Record<string, unknown>) => {
      harness.signInRecords.push(input)
    },
  }))

  mocker.module("#lib/server/auth.ts", () => ({
    auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
      harness.auditCalls.push({ event, details })
    },
  }))

  mocker.module("#runtime-env", () => ({
    ...actualEnv,
    env: () => ({ ADMIN_CONSOLE_URL: "https://console.test" }),
  }))
}

type Handler = (args: { request: Request }) => Promise<Response>

let handler: Handler | null = null

export async function loadTokenRoute(): Promise<void> {
  const route = await import("./+server")
  handler = route.POST as unknown as Handler
}

export function formRequest(fields: Record<string, string>): Request {
  return new Request("https://console.test/api/oidc/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: "ellmgate-tui", ...fields }).toString(),
  })
}

export function codeExchange(fields: Record<string, string> = {}): Request {
  return formRequest({
    grant_type: "authorization_code",
    code: "code",
    code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    ...fields,
  })
}

export function refreshRequest(fields: Record<string, string> = {}): Request {
  return formRequest({ grant_type: "refresh_token", refresh_token: "refresh", ...fields })
}

export async function invoke(request: Request): Promise<Response> {
  if (!handler) throw new Error("the token route is not loaded")
  return handler({ request })
}

export function authCodeFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: "user-uuid",
    tid: "tenant",
    groups: [],
    clientId: "ellmgate-tui",
    codeChallenge: "challenge",
    authTime: Math.floor(Date.now() / 1000) - 120,
    ...overrides,
  }
}

export function refreshGrantFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: "user-uuid",
    tid: "tenant",
    groups: [],
    clientId: "ellmgate-tui",
    authTime: Math.floor(Date.now() / 1000) - 120,
    issuedAt: Date.now() - 1_000,
    ...overrides,
  }
}
