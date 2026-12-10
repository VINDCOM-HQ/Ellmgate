import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"

let denyStatus: 401 | 403 | null = null
let authMode: "local" | "sso" = "sso"
let session: { idpType: string; idpToken: string; csrfToken?: string; createdAt?: number } | null = null
let actor = { isOwner: true, authSource: "local", userUuid: "owner-uuid" as string | null }
let passwordValid = true
let csrfChecks = 0
let status = {
  level: "unknown" as "idp_auth_time" | "engine_tracked" | "unknown",
  observed: false,
  pinned: false,
  pendingDowngrade: null as null | { observations: number; since: string },
}
const IDP_ISSUER = "https://idp.example.com"
let currentIssuer: string | null = IDP_ISSUER
let confirmResult: unknown = "nothing_pending"
let pinResult: unknown = "unchanged"
let pinCalls: boolean[] = []
let pinArgs: Array<{ issuer: string | null; pinned: boolean; acknowledgeUnobserved: boolean }> = []
let issuerSeen: Array<string | null> = []
let audits: Array<{ status: number; options: Record<string, unknown> }> = []

let ssoLicensed = true
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  IDENTITY_PROVIDER_FEATURE: "oidcSso",
  deploymentLicensesIdentityProvider: async () => ssoLicensed,
  requireIdentityProviderLicence: async () => {
    if (!ssoLicensed) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "This feature requires an Enterprise license.")
    }
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (denyStatus) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(denyStatus, denyStatus === 401 ? "Unauthorized" : "Forbidden")
    }
    return { tenantId: "t", userId: "u", email: "e", roles: ["admin"], session }
  },
  validateCsrf: () => {
    csrfChecks += 1
  },
}))
mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => authMode }))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({ resolveAdminActor: async () => actor }))
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: { verifyCurrentPassword: async () => passwordValid },
}))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumePasswordGrantAttempt: async () => true,
  appSignInAttempt: async () => ({ allowed: true }),
}))
mock.module("#lib/server/identity-provider-issuer.ts", () => ({
  IdentityProviderIssuer: { current: async () => currentIssuer },
}))
mock.module("#lib/server/agent-session-assurance.ts", () => ({
  AgentSessionAssurance: {
    status: async (_tenant: string, issuer: string | null) => {
      issuerSeen.push(issuer)
      return status
    },
    confirmDowngrade: async (_tenant: string, issuer: string | null) => {
      issuerSeen.push(issuer)
      return confirmResult
    },
    setPinned: async (_tenant: string, issuer: string | null, pinned: boolean, acknowledgeUnobserved: boolean) => {
      pinCalls.push(pinned)
      pinArgs.push({ issuer, pinned, acknowledgeUnobserved })
      return pinResult
    },
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, code: number, options: Record<string, unknown>) => {
    audits.push({ status: code, options })
  },
}))

const { GET } = await import("./+server")
const confirmations = await import("./downgrade-confirmations/+server")
const pin = await import("./pin/+server")

function token(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "RS256" })}.${encode(payload)}.signature`
}

async function read() {
  const response = await (GET as unknown as (args: { request: Request }) => Promise<Response>)({
    request: new Request("https://console.test/api/v1/identity-provider/session-assurance"),
  })
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() }
}

async function act(body: { action?: string } & Record<string, unknown>) {
  const { action, ...rest } = body
  const toPin = action === "set_pin"
  const path = toPin ? "pin" : "downgrade-confirmations"
  const request = new Request(`https://console.test/api/v1/identity-provider/session-assurance/${path}`, {
    method: toPin ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action === "set_pin" || action === "confirm_downgrade" ? rest : body),
  })
  bindRequestClientAddress(request, "203.0.113.9")
  const handler = toPin ? pin.PUT : confirmations.POST
  const response = await (handler as unknown as (args: { request: Request }) => Promise<Response>)({ request })
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() }
}

describe("/api/v1/identity-provider/session-assurance", () => {
  beforeEach(() => {
    denyStatus = null
    authMode = "local"
    session = { idpType: "local", idpToken: "", csrfToken: "c" }
    actor = { isOwner: true, authSource: "local", userUuid: "owner-uuid" }
    passwordValid = true
    csrfChecks = 0
    status = { level: "unknown", observed: false, pinned: false, pendingDowngrade: null }
    currentIssuer = IDP_ISSUER
    confirmResult = "nothing_pending"
    pinResult = "unchanged"
    pinCalls = []
    pinArgs = []
    issuerSeen = []
    audits = []
    ssoLicensed = true
  })

  it("keeps the local-mode reading and relaxing actions working without the oidcSso licence", async () => {
    ssoLicensed = false
    authMode = "local"
    expect((await read()).status).toBe(200)
    pinResult = { issuer: IDP_ISSUER, from: true, to: false, unobserved: false }
    expect((await act({ action: "set_pin", pinned: false, password: "pw" })).status).toBe(200)
    expect(pinCalls).toEqual([false])
    confirmResult = { issuer: IDP_ISSUER, from: "idp_auth_time", to: "engine_tracked", cause: "administrator" }
    expect((await act({ action: "confirm_downgrade", password: "pw" })).status).toBe(200)
  })

  it("refuses to turn on strict mode, which needs the identity provider, without the oidcSso licence", async () => {
    ssoLicensed = false
    pinResult = { issuer: IDP_ISSUER, from: false, to: true, unobserved: false }
    const refused = await act({ action: "set_pin", pinned: true })
    expect(refused.status).toBe(403)
    expect(refused.body).toMatchObject({ error: { message: "This feature requires an Enterprise license." } })
    expect(pinCalls).toEqual([])
    expect(audits).toHaveLength(0)
  })

  it("requires an authenticated administrator for reading and changing", async () => {
    for (const code of [401, 403] as const) {
      denyStatus = code
      expect((await read()).status).toBe(code)
      expect((await act({ action: "confirm_downgrade", password: "pw" })).status).toBe(code)
    }
    expect(audits).toHaveLength(0)
  })

  it("reports the recorded level, falling back to the administrator's sign-in", async () => {
    authMode = "sso"
    session = { idpType: "entra", idpToken: token({ sub: "u", auth_time: 1_800_000_000 }) }
    let result = await read()
    expect(result.cache).toBe("no-store")
    expect(result.body.data).toMatchObject({ assurance: "idp_auth_time", provider: "entra", pinned: false })
    expect(result.body.data.observed).toBe(false)
    status = {
      level: "idp_auth_time",
      observed: true,
      pinned: true,
      pendingDowngrade: { observations: 2, since: "2027-01-01T00:00:00.000Z" },
    }
    result = await read()
    expect(result.body.data).toMatchObject({ pinned: true, observed: true, pendingDowngrade: { observations: 2 } })
    expect(issuerSeen).toEqual([IDP_ISSUER, IDP_ISSUER])
  })

  it("confirming a downgrade needs the owner's re-authentication and a CSRF-checked session", async () => {
    confirmResult = { issuer: IDP_ISSUER, from: "idp_auth_time", to: "engine_tracked", cause: "administrator" }
    expect((await act({ action: "confirm_downgrade" })).status).toBe(400)
    passwordValid = false
    expect((await act({ action: "confirm_downgrade", password: "wrong" })).status).toBe(403)
    passwordValid = true
    actor = { ...actor, isOwner: false }
    expect((await act({ action: "confirm_downgrade", password: "pw" })).status).toBe(403)
    actor = { ...actor, isOwner: true }
    expect(audits).toHaveLength(0)
    const result = await act({ action: "confirm_downgrade", password: "pw" })
    expect(result.status).toBe(200)
    expect(result.cache).toBe("no-store")
    expect(csrfChecks).toBeGreaterThan(0)
    expect(audits).toEqual([
      {
        status: 200,
        options: expect.objectContaining({
          action: "agent_session_assurance_confirm_downgrade",
          resource: "agent_session_assurance",
          forceLog: true,
          details: {
            issuer: IDP_ISSUER,
            cause: "administrator",
            change: { v: 1, fields: ["level"], masked: [] },
          },
        }),
      },
    ])
    expect(issuerSeen).toEqual([IDP_ISSUER])
  })

  it("an SSO owner must have signed in recently to confirm", async () => {
    authMode = "sso"
    actor = { isOwner: true, authSource: "sso", userUuid: null }
    confirmResult = { issuer: IDP_ISSUER, from: "idp_auth_time", to: "engine_tracked", cause: "administrator" }
    session = { idpType: "entra", idpToken: token({ auth_time: Math.floor(Date.now() / 1000) - 3600 }) }
    expect((await act({ action: "confirm_downgrade" })).status).toBe(403)
    session = { idpType: "entra", idpToken: token({ auth_time: Math.floor(Date.now() / 1000) - 30 }) }
    expect((await act({ action: "confirm_downgrade" })).status).toBe(200)
  })

  it("an SSO owner whose identity provider omits auth_time steps up by signing in to the console again", async () => {
    authMode = "sso"
    actor = { isOwner: true, authSource: "sso", userUuid: null }
    confirmResult = { issuer: IDP_ISSUER, from: "idp_auth_time", to: "engine_tracked", cause: "administrator" }
    session = { idpType: "okta", idpToken: token({ sub: "u" }), createdAt: Date.now() - 3_600_000 }
    const stale = await act({ action: "confirm_downgrade" })
    expect(stale.status).toBe(403)
    expect(stale.body.error.code).toBe("recent_sign_in_required")
    session = { idpType: "okta", idpToken: token({ sub: "u" }), createdAt: Date.now() - 30_000 }
    expect((await act({ action: "confirm_downgrade" })).status).toBe(200)
  })

  it("an SSO owner without auth_time can turn strict mode off after a fresh console sign-in", async () => {
    authMode = "sso"
    actor = { isOwner: true, authSource: "sso", userUuid: null }
    pinResult = { issuer: IDP_ISSUER, from: true, to: false, unobserved: false }
    session = { idpType: "okta", idpToken: token({ sub: "u" }), createdAt: Date.now() - 3_600_000 }
    expect((await act({ action: "set_pin", pinned: false })).status).toBe(403)
    expect(pinCalls).toEqual([])
    session = { idpType: "okta", idpToken: token({ sub: "u" }), createdAt: Date.now() - 30_000 }
    expect((await act({ action: "set_pin", pinned: false })).status).toBe(200)
    expect(pinCalls).toEqual([false])
  })

  it("refuses to confirm while strict mode is on or nothing is pending", async () => {
    const nothing = await act({ action: "confirm_downgrade", password: "pw" })
    expect(nothing.status).toBe(409)
    expect(nothing.body.error.code).toBe("no_pending_downgrade")
    confirmResult = "pinned"
    const pinned = await act({ action: "confirm_downgrade", password: "pw" })
    expect(pinned.status).toBe(409)
    expect(pinned.body.error.code).toBe("session_assurance_pinned")
    expect(pinned.body.error.message).toContain("strict")
    expect(audits).toHaveLength(0)
  })

  it("turning strict mode on needs no re-authentication but only works at the identity provider level", async () => {
    pinResult = "not_idp_auth_time"
    const refused = await act({ action: "set_pin", pinned: true })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe("idp_auth_time_missing")
    expect(refused.body.error.message).toContain("auth_time")
    pinResult = { issuer: IDP_ISSUER, from: false, to: true, unobserved: false }
    expect((await act({ action: "set_pin", pinned: true })).status).toBe(200)
    expect(audits[0]?.options).toMatchObject({
      action: "agent_session_assurance_pin",
      details: { issuer: IDP_ISSUER, unobserved: false, change: { v: 1, fields: ["pinned"], masked: [] } },
    })
    expect(audits[0]?.options.details).not.toHaveProperty("from")
    expect(audits[0]?.options.details).not.toHaveProperty("to")
  })

  it("strict mode for an identity provider no agent has signed in through needs an acknowledgement, which is audited", async () => {
    pinResult = "idp_auth_time_unobserved"
    const refused = await act({ action: "set_pin", pinned: true })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe("idp_auth_time_unobserved")
    expect(refused.body.error.message).toContain("acknowledge")
    expect(pinArgs).toEqual([{ issuer: IDP_ISSUER, pinned: true, acknowledgeUnobserved: false }])
    expect(audits).toHaveLength(0)
    pinResult = { issuer: IDP_ISSUER, from: false, to: true, unobserved: true }
    expect((await act({ action: "set_pin", pinned: true, acknowledgeUnobserved: true })).status).toBe(200)
    expect(pinArgs[1]).toEqual({ issuer: IDP_ISSUER, pinned: true, acknowledgeUnobserved: true })
    expect(audits).toEqual([
      {
        status: 200,
        options: expect.objectContaining({
          action: "agent_session_assurance_pin",
          resource: "agent_session_assurance",
          details: {
            issuer: IDP_ISSUER,
            unobserved: true,
            change: { v: 1, fields: ["pinned"], masked: [] },
          },
        }),
      },
    ])
  })

  it("strict mode needs an identity provider whose agent tokens the gateway checks", async () => {
    currentIssuer = null
    pinResult = "identity_provider_required"
    const refused = await act({ action: "set_pin", pinned: true, acknowledgeUnobserved: true })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe("identity_provider_required")
    expect(pinArgs).toEqual([{ issuer: null, pinned: true, acknowledgeUnobserved: true }])
  })

  it("turning strict mode off needs the owner's re-authentication", async () => {
    pinResult = { issuer: IDP_ISSUER, from: true, to: false, unobserved: false }
    expect((await act({ action: "set_pin", pinned: false })).status).toBe(400)
    expect(pinCalls).toEqual([])
    expect((await act({ action: "set_pin", pinned: false, password: "pw" })).status).toBe(200)
    expect(pinCalls).toEqual([false])
  })

  it("refuses malformed requests", async () => {
    for (const body of [
      { action: "set_pin" },
      { action: "downgrade" },
      { action: "set_pin" },
      { action: "set_pin", pinned: "yes" },
      { action: "set_pin", pinned: true, acknowledgeUnobserved: "yes" },
      { action: "confirm_downgrade", extra: 1 },
      { action: "confirm_downgrade", password: "x".repeat(1025) },
    ]) {
      expect((await act(body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(audits).toHaveLength(0)
  })
})

afterAll(() => {
  mock.restore()
})
