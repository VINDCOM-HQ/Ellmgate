import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import type { RevokeInput } from "#lib/server/enrollment/revocation-service.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const MINE = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const THEIRS = "7f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const OWNER = "d0000000-0000-4000-8000-00000000000a"
const CSRF = "c".repeat(64)

type Session = { csrfToken: string; idpToken?: string; createdAt?: number }
type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: Session | null }

let authResult: Auth
let authFailure: ApiError | null
let actor: {
  userUuid: string | null
  auditId: string
  email: string | null
  authSource: string | null
  isOwner: boolean
}
let passwordOk: boolean
let passwordAttemptsAllowed: boolean
let rateAllowed: boolean
const revokeCalls: RevokeInput[] = []
const listCalls: Array<{ tenantId: string; query: Record<string, unknown> }> = []

const activations = new Map([
  [MINE, { tenantId: TENANT, status: "active" as const }],
  [THEIRS, { tenantId: FOREIGN_TENANT, status: "active" as const }],
])

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/enrollment/activation-read.ts", () => ({
  listActivationPage: async (tenantId: string, query: Record<string, unknown>) => {
    listCalls.push({ tenantId, query })
    return { items: [], nextCursor: query.cursor ? null : "bmV4dA" }
  },
  findTenantActivation: async (tenantId: string, id: string) => {
    const found = activations.get(id)
    return found && found.tenantId === tenantId ? { id, status: found.status } : null
  },
}))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({ resolveAdminActor: async () => actor }))
mock.module("#lib/server/enrollment/revocation-service.ts", () => ({
  revokeActivations: async (input: RevokeInput) => {
    revokeCalls.push(input)
    const ids = input.scope.kind === "ids" ? [...input.scope.ids] : [MINE]
    return { revokedIds: ids, registrationsRevoked: ids.length }
  },
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "198.51.100.4",
  allowEnrollmentRequest: async () => rateAllowed,
}))
mock.module("#lib/server/local-admin.ts", () => ({ LocalAdmin: { verifyCurrentPassword: async () => passwordOk } }))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumePasswordGrantAttempt: async () => passwordAttemptsAllowed,
  appSignInAttempt: async () =>
    passwordAttemptsAllowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 120 },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const list = await import("./+server")
const single = await import("./[id]/revocation/+server")
const bulk = await import("../enrollment-activation-revocations/+server")

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode(payload)}.sig`
}

function revokeOne(id: string, headers: Record<string, string> = {}) {
  return single.POST({
    request: new Request(`https://console.example.com/api/v1/enrollment-activations/${id}/revocation`, {
      method: "POST",
      headers,
    }),
    params: { id },
  } as never)
}

function revokeMany(body: unknown, headers: Record<string, string> = {}) {
  return bulk.POST({
    request: new Request("https://console.example.com/api/v1/enrollment-activation-revocations", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  } as never)
}

beforeEach(() => {
  authResult = {
    tenantId: TENANT,
    userId: "local:owner@example.test",
    email: "owner@example.test",
    roles: ["admin"],
    session: { csrfToken: CSRF },
  }
  authFailure = null
  actor = { userUuid: OWNER, auditId: OWNER, email: "owner@example.test", authSource: "local", isOwner: true }
  passwordOk = true
  passwordAttemptsAllowed = true
  rateAllowed = true
  revokeCalls.length = 0
  listCalls.length = 0
})

afterAll(() => mock.restore())

const csrf = { "x-csrf-token": CSRF }

describe("GET /api/v1/enrollment-activations", () => {
  it("lists only the caller's tenant and validates filters", async () => {
    const url = new URL("https://console.example.com/api/v1/enrollment-activations?status=revoked&limit=50")
    const res = await list.GET({ request: new Request(url), url } as never)
    expect(res.status).toBe(200)
    expect(listCalls).toEqual([{ tenantId: TENANT, query: { status: "revoked", limit: 50 } }])
    const bad = new URL("https://console.example.com/api/v1/enrollment-activations?status=pwned&tokenId=x")
    expect((await list.GET({ request: new Request(bad), url: bad } as never)).status).toBe(400)
    const extra = new URL("https://console.example.com/api/v1/enrollment-activations?tenantId=" + FOREIGN_TENANT)
    expect((await list.GET({ request: new Request(extra), url: extra } as never)).status).toBe(400)
  })

  it("filters by adoption state, pages with a cursor and returns the next cursor", async () => {
    const url = new URL("https://console.example.com/api/v1/enrollment-activations?attestation=attestable&limit=500")
    const body = await (await list.GET({ request: new Request(url), url } as never)).json()
    expect(body).toEqual({ data: [], nextCursor: "bmV4dA" })
    expect(listCalls.at(-1)).toEqual({ tenantId: TENANT, query: { attestation: "attestable", limit: 500 } })
    const next = new URL("https://console.example.com/api/v1/enrollment-activations?cursor=bmV4dA")
    expect(await (await list.GET({ request: new Request(next), url: next } as never)).json()).toEqual({
      data: [],
      nextCursor: null,
    })
    for (const query of ["attestation=tpm", "limit=501", "cursor=a/b"]) {
      const bad = new URL(`https://console.example.com/api/v1/enrollment-activations?${query}`)
      expect((await list.GET({ request: new Request(bad), url: bad } as never)).status).toBe(400)
    }
  })

  it("requires the admin permission", async () => {
    authFailure = new ApiError(401, "Missing or invalid authentication")
    const url = new URL("https://console.example.com/api/v1/enrollment-activations")
    expect((await list.GET({ request: new Request(url), url } as never)).status).toBe(401)
  })
})

describe("POST /api/v1/enrollment-activations/[id]/revocation", () => {
  it("revokes an activation of the caller's tenant", async () => {
    const res = await revokeOne(MINE, csrf)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { id: MINE, status: "revoked", registrationsRevoked: 1 } })
    expect(revokeCalls[0]).toMatchObject({ tenantId: TENANT, scope: { kind: "ids", ids: [MINE] }, actorUserId: OWNER })
  })

  it("answers 404 for a foreign-tenant negative control and revokes nothing", async () => {
    expect((await revokeOne(THEIRS, csrf)).status).toBe(404)
    expect(revokeCalls).toEqual([])
  })

  it("rejects a malformed id", async () => {
    expect((await revokeOne("../../etc", csrf)).status).toBe(400)
  })

  it("requires authentication, the admin permission and CSRF", async () => {
    expect((await revokeOne(MINE)).status).toBe(403)
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await revokeOne(MINE, csrf)).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await revokeOne(MINE, csrf)).status).toBe(403)
    expect(revokeCalls).toEqual([])
  })

  it("is rate limited", async () => {
    rateAllowed = false
    expect((await revokeOne(MINE, csrf)).status).toBe(429)
  })
})

describe("POST /api/v1/enrollment-activation-revocations", () => {
  it("revokes a selection scoped to the caller's tenant", async () => {
    const res = await revokeMany({ scope: "selected", activationIds: [MINE, THEIRS] }, csrf)
    expect(res.status).toBe(200)
    expect(revokeCalls[0]).toMatchObject({ tenantId: TENANT, scope: { kind: "ids", ids: [MINE, THEIRS] } })
  })

  it("revokes every activation of a token", async () => {
    const tokenId = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
    expect((await revokeMany({ scope: "token", tokenId }, csrf)).status).toBe(200)
    expect(revokeCalls[0]?.scope).toEqual({ kind: "token", tokenId })
  })

  it("validates the selection", async () => {
    for (const body of [
      { scope: "selected", activationIds: [] },
      { scope: "selected", activationIds: ["nope"] },
      { scope: "everything" },
      { scope: "all", password: "" },
    ]) {
      expect((await revokeMany(body, csrf)).status).toBe(400)
    }
    expect(revokeCalls).toEqual([])
  })

  it("requires CSRF for browser sessions", async () => {
    expect((await revokeMany({ scope: "selected", activationIds: [MINE] })).status).toBe(403)
    expect(revokeCalls).toEqual([])
  })

  it("lets a local owner revoke every device after re-entering the password", async () => {
    const res = await revokeMany({ scope: "all", password: "correct horse battery" }, csrf)
    expect(res.status).toBe(200)
    expect(revokeCalls[0]?.scope).toEqual({ kind: "all" })
  })

  it("refuses revoke-all without a password, with a wrong password, or when throttled", async () => {
    expect((await revokeMany({ scope: "all" }, csrf)).status).toBe(400)
    passwordOk = false
    const wrong = await revokeMany({ scope: "all", password: "guess" }, csrf)
    expect(wrong.status).toBe(403)
    expect((await wrong.json()).error.code).toBe("reauthentication_failed")
    passwordAttemptsAllowed = false
    expect((await revokeMany({ scope: "all", password: "guess" }, csrf)).status).toBe(429)
    expect(revokeCalls).toEqual([])
  })

  it("refuses revoke-all for an administrator who is not the owner", async () => {
    actor = { ...actor, isOwner: false }
    const res = await revokeMany({ scope: "all", password: "correct horse battery" }, csrf)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe("owner_required")
    expect(revokeCalls).toEqual([])
  })

  it("refuses revoke-all from a bearer token without an interactive session", async () => {
    authResult = { ...authResult, session: null }
    const res = await revokeMany({ scope: "all", password: "correct horse battery" })
    expect(res.status).toBe(403)
    expect(revokeCalls).toEqual([])
  })

  it("requires an SSO owner to have signed in within five minutes", async () => {
    actor = { ...actor, authSource: "oidc" }
    const now = Math.floor(Date.now() / 1000)
    authResult = { ...authResult, session: { csrfToken: CSRF, idpToken: jwt({ auth_time: now - 3600 }) } }
    const stale = await revokeMany({ scope: "all" }, csrf)
    expect(stale.status).toBe(403)
    expect((await stale.json()).error.code).toBe("recent_sign_in_required")
    authResult = { ...authResult, session: { csrfToken: CSRF, idpToken: jwt({ auth_time: now - 30 }) } }
    expect((await revokeMany({ scope: "all" }, csrf)).status).toBe(200)
  })

  it("lets an SSO owner whose identity provider omits auth_time step up with a fresh console sign-in", async () => {
    actor = { ...actor, authSource: "oidc" }
    const noAuthTime = jwt({ sub: "owner" })
    authResult = {
      ...authResult,
      session: { csrfToken: CSRF, idpToken: noAuthTime, createdAt: Date.now() - 3_600_000 },
    }
    const stale = await revokeMany({ scope: "all" }, csrf)
    expect(stale.status).toBe(403)
    expect((await stale.json()).error.code).toBe("recent_sign_in_required")
    expect(revokeCalls).toEqual([])
    authResult = { ...authResult, session: { csrfToken: CSRF, idpToken: noAuthTime, createdAt: Date.now() - 30_000 } }
    expect((await revokeMany({ scope: "all" }, csrf)).status).toBe(200)
  })

  it("never lets a fresh console session rescue a stale auth_time", async () => {
    actor = { ...actor, authSource: "oidc" }
    const now = Math.floor(Date.now() / 1000)
    authResult = {
      ...authResult,
      session: { csrfToken: CSRF, idpToken: jwt({ auth_time: now - 3600 }), createdAt: Date.now() - 1000 },
    }
    expect((await revokeMany({ scope: "all" }, csrf)).status).toBe(403)
    expect(revokeCalls).toEqual([])
  })
})
