import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { TokenExchange } from "@vindcom/enterprise-core/oidc/token-exchange"

const TENANT = "22222222-2222-4222-8222-222222222222"
const now = () => Math.floor(Date.now() / 1000)

type Claims = Record<string, unknown>

const state = {
  mode: "oidc" as "oidc" | "local",
  provider: "google",
  webuiClientId: "webui-app" as string | null,
  verified: null as Claims | null,
  verifyCalls: [] as Array<{ audiences: readonly string[] }>,
  tenant: TENANT as string | null,
  ensured: [] as Array<Record<string, unknown>>,
  rulesApplied: [] as Array<Record<string, unknown>>,
  suspended: false,
  issueCalls: [] as Array<{ auth: Record<string, unknown>; input: Record<string, unknown> }>,
  issueFailure: null as { status: number } | null,
  audits: [] as Array<Record<string, unknown>>,
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

mock.module("#lib/server/api-utils.ts", () => ({ ApiError }))
mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => state.mode }))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    current: () => ({
      enabled: true,
      provider: state.provider,
      adminClientId: "admin-app",
      agentClientIds: ["agent-app"],
      webuiClientId: state.webuiClientId,
      additionalAudiences: [],
      domain: "example.com",
      tenantDirectoryId: "acme-directory",
      claimUserId: null,
      claimEmail: null,
      claimGroups: null,
    }),
    ssoEnv: () => ({}),
  },
}))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  loadEnterpriseOidcLogin: async () => ({
    verifyForAudiences: async (input: { audiences: readonly string[] }) => {
      state.verifyCalls.push({ audiences: input.audiences })
      if (!state.verified) throw new Error("bad signature")
      return state.verified
    },
  }),
}))
mock.module("#lib/server/tenant-cache.ts", () => ({ TenantCache: { resolve: async () => state.tenant } }))
mock.module("#lib/server/auto-provision.ts", () => ({
  ensureUser: async (input: Record<string, unknown>) => {
    state.ensured.push(input)
    return { id: "user-row", created: true }
  },
  applyProvisioningDepartmentRules: async (input: Record<string, unknown>) => {
    state.rulesApplied.push(input)
  },
}))
mock.module("#lib/server/account-suspension.ts", () => ({
  assertCallerNotSuspended: async () => {
    if (state.suspended) throw new ApiError(403, "suspended")
  },
}))
mock.module("#lib/server/gateway-chat-token.ts", () => ({
  issueGatewayAccessToken: async (auth: Record<string, unknown>, input: Record<string, unknown>) => {
    state.issueCalls.push({ auth, input })
    if (state.issueFailure) throw new ApiError(state.issueFailure.status, "refused")
    return { token: "console.at.jwt", expiresAt: now() + Number(input.ttlSeconds) }
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (_event: string, details: Record<string, unknown>) => {
    state.audits.push(details)
  },
}))

const { TokenExchangeGrant } = await import("./oidc-token-exchange")

function googleClaims(overrides: Claims = {}): Claims {
  return {
    iss: "https://accounts.google.com",
    aud: "agent-app",
    azp: "agent-app",
    sub: "1048573629",
    email: "ada@example.com",
    email_verified: true,
    hd: "example.com",
    name: "Ada",
    iat: now() - 10,
    exp: now() + 3000,
    ...overrides,
  }
}

function form(overrides: Record<string, string | null> = {}): FormData {
  const fields: Record<string, string | null> = {
    grant_type: TokenExchange.GRANT_TYPE,
    client_id: "agent-app",
    subject_token: "google.id.token",
    subject_token_type: TokenExchange.ID_TOKEN_TYPE,
    requested_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
    ...overrides,
  }
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) if (value !== null) body.set(name, value)
  return body
}

async function exchange(body: FormData = form()) {
  const res = await TokenExchangeGrant.handle(body)
  return { res, body: (await res.json()) as Record<string, unknown> }
}

describe("TokenExchangeGrant.handle", () => {
  beforeEach(() => {
    state.mode = "oidc"
    state.provider = "google"
    state.webuiClientId = "webui-app"
    state.verified = googleClaims()
    state.verifyCalls = []
    state.tenant = TENANT
    state.ensured = []
    state.rulesApplied = []
    state.suspended = false
    state.issueCalls = []
    state.issueFailure = null
    state.audits = []
  })

  it("turns a verified Google Workspace ID token into a short-lived console access token", async () => {
    const { res, body } = await exchange()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(body).toEqual({
      access_token: "console.at.jwt",
      issued_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: TokenExchangeGrant.TTL_SECONDS,
    })
    expect(state.verifyCalls).toEqual([{ audiences: ["agent-app"] }])
    expect(state.ensured[0]).toMatchObject({ tenantId: TENANT, userId: "1048573629", email: "ada@example.com" })
    expect(state.issueCalls[0]?.input).toEqual({ clientId: "agent-app", ttlSeconds: TokenExchangeGrant.TTL_SECONDS })
    expect(state.issueCalls[0]?.auth).toMatchObject({ tenantId: TENANT, userId: "1048573629", clientId: "agent-app" })
  })

  it("records the successful exchange with the user, client and grant type, never the tokens", async () => {
    await exchange()
    expect(state.audits).toEqual([
      {
        tenantId: TENANT,
        userId: "1048573629",
        subjectSpace: "idp",
        clientId: "agent-app",
        grantType: "token_exchange",
      },
    ])
    const recorded = JSON.stringify(state.audits)
    expect(recorded).not.toContain("google.id.token")
    expect(recorded).not.toContain("console.at.jwt")
  })

  it("never outlives the subject token", async () => {
    state.verified = googleClaims({ exp: now() + 120 })
    const { body } = await exchange()
    expect(Number(body.expires_in)).toBeLessThanOrEqual(120)
  })

  it("validates the RFC 8693 form", async () => {
    for (const overrides of [
      { client_id: null },
      { subject_token: null },
      { subject_token_type: TokenExchange.ACCESS_TOKEN_TYPE },
      { subject_token_type: null },
      { requested_token_type: "urn:ietf:params:oauth:token-type:refresh_token" },
      { subject_token: "x".repeat(20_000) },
    ]) {
      const { res, body } = await exchange(form(overrides))
      expect(res.status).toBe(400)
      expect(body.error).toBe("invalid_request")
    }
    expect(state.verifyCalls).toHaveLength(0)
  })

  it("is offered only for identity providers whose access tokens the gateway cannot verify", async () => {
    state.provider = "entra"
    expect((await exchange()).body.error).toBe("unsupported_grant_type")
    state.mode = "local"
    state.provider = "google"
    expect((await exchange()).body.error).toBe("unsupported_grant_type")
  })

  it("refuses a client that is not a registered agent client", async () => {
    const { res, body } = await exchange(form({ client_id: "admin-app" }))
    expect(res.status).toBe(401)
    expect(res.headers.get("www-authenticate")).toBe('Basic realm="ellmgate"')
    expect(body.error).toBe("invalid_client")
    expect(state.verifyCalls).toHaveLength(0)
  })

  it("exchanges the WebUI's own client like an agent client, bound to the WebUI client id", async () => {
    state.verified = googleClaims({ aud: "webui-app", azp: "webui-app" })
    const { res, body } = await exchange(form({ client_id: "webui-app" }))
    expect(res.status).toBe(200)
    expect(body.access_token).toBe("console.at.jwt")
    expect(state.verifyCalls).toEqual([{ audiences: ["webui-app"] }])
    expect(state.issueCalls[0]?.input).toEqual({ clientId: "webui-app", ttlSeconds: TokenExchangeGrant.TTL_SECONDS })
  })

  it("refuses the WebUI client id when none is configured or it is shared with another client", async () => {
    for (const webuiClientId of [null, "agent-app", "ADMIN-APP", "ellmgate-webui"]) {
      state.webuiClientId = webuiClientId
      const { res, body } = await exchange(form({ client_id: "webui-app" }))
      expect(res.status).toBe(401)
      expect(body.error).toBe("invalid_client")
    }
    expect(state.verifyCalls).toHaveLength(0)
  })

  it("refuses a subject token that fails verification, names another party or another Workspace", async () => {
    for (const verified of [
      null,
      googleClaims({ azp: "someone-else" }),
      googleClaims({ hd: "evil.com" }),
      googleClaims({ hd: undefined }),
      googleClaims({ email_verified: false }),
      googleClaims({ exp: now() - 1 }),
    ]) {
      state.verified = verified
      const { res, body } = await exchange()
      expect(res.status).toBe(400)
      expect(body.error).toBe("invalid_grant")
    }
    expect(state.issueCalls).toHaveLength(0)
    expect(state.audits.length).toBeGreaterThan(0)
  })

  it("refuses a user outside the deployment tenant, a suspended user and a revoked credential", async () => {
    state.tenant = null
    expect((await exchange()).body.error).toBe("access_denied")
    state.tenant = TENANT
    state.suspended = true
    expect((await exchange()).body.error).toBe("access_denied")
    expect(state.rulesApplied).toEqual([])
    expect(state.ensured.at(-1)).toMatchObject({ deferDepartmentRules: true })
    state.suspended = false
    state.issueFailure = { status: 401 }
    expect((await exchange()).body.error).toBe("invalid_grant")
    state.issueFailure = { status: 403 }
    expect((await exchange()).body.error).toBe("access_denied")
  })
})

afterAll(() => {
  mock.restore()
})
