import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import type { EnrollmentTokenRow, RevokeTokenInput } from "#lib/server/enrollment/token-lifecycle.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const MINE = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const THEIRS = "4b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const ACTOR = "d0000000-0000-4000-8000-00000000000a"
const CSRF = "c".repeat(64)

type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: { csrfToken: string } | null }

let authResult: Auth
let authFailure: ApiError | null
let audits: Array<Record<string, unknown>>
let tokens: EnrollmentTokenRow[]
let revocations: RevokeTokenInput[]

function row(id: string, tenantId: string): EnrollmentTokenRow {
  return {
    id,
    tenantId,
    tokenClass: "bulk",
    enrollmentKeyEnc: `ek2:sealed-${id}`,
    label: "fleet",
    maxActivations: 5,
    activationCount: 0,
    hourlyCap: 5,
    usageAlertedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    makRequirement: "optional",
    botHostId: null,
    revoked: false,
    revokedAt: null,
    revokedBy: null,
    createdBy: TENANT,
    createdByEmail: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => ACTOR }))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_a: unknown, _r: unknown, _s: number, options: Record<string, unknown>) => void audits.push(options),
}))
mock.module("#lib/server/enrollment/token-lifecycle.ts", () => ({
  tokenDeviceCount: async () => 2,
  revokeEnrollmentToken: async (input: RevokeTokenInput) => {
    revocations.push(input)
    const token = tokens.find((entry) => entry.id === input.id && entry.tenantId === input.tenantId)
    if (!token) return { kind: "not_found" }
    if (token.revoked) return { kind: "already_revoked", row: token }
    const revoked = { ...token, revoked: true, revokedAt: input.now, revokedBy: input.actorUserId }
    tokens = tokens.map((entry) => (entry.id === token.id ? revoked : entry))
    return { kind: "revoked", row: revoked }
  },
}))

const { POST } = await import("./+server")

function revoke(id: string, headers: Record<string, string> = {}) {
  return POST({
    request: new Request(`https://console.example.com/api/v1/enrollments/${id}/revocation`, {
      method: "POST",
      headers,
    }),
    params: { id },
  } as never)
}

beforeEach(() => {
  authResult = { tenantId: TENANT, userId: "admin", email: "admin@example.test", roles: ["admin"], session: null }
  authFailure = null
  audits = []
  revocations = []
  tokens = [row(MINE, TENANT), row(THEIRS, FOREIGN_TENANT)]
})

afterAll(() => mock.restore())

describe("POST /api/v1/enrollments/[id]/revocation", () => {
  it("revokes the token, audits it once and answers the token without its sealed key", async () => {
    const res = await revoke(MINE)
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const text = await res.text()
    expect(text).not.toContain("ek2:")
    expect(JSON.parse(text).data).toMatchObject({ id: MINE, revoked: true, deviceCount: 2 })
    expect(revocations[0]).toMatchObject({ tenantId: TENANT, id: MINE, actorUserId: ACTOR })
    expect(audits).toEqual([
      expect.objectContaining({ action: "enrollment_token_revoke", resource: "enrollment_token", resourceId: MINE }),
    ])
    expect(audits[0]?.details).toEqual({ change: { v: 1, fields: ["revoked", "revokedAt", "revokedBy"], masked: [] } })
  })

  it("is idempotent: a repeat answers 200 and writes no second audit record", async () => {
    expect((await revoke(MINE)).status).toBe(200)
    const again = await revoke(MINE)
    expect(again.status).toBe(200)
    expect((await again.json()).data.revoked).toBe(true)
    expect(audits).toHaveLength(1)
  })

  it("answers 404 for a foreign-tenant negative control and leaves it untouched", async () => {
    expect((await revoke(THEIRS)).status).toBe(404)
    expect(revocations[0]).toMatchObject({ tenantId: TENANT, id: THEIRS })
    expect(tokens.find((token) => token.id === THEIRS)?.revoked).toBe(false)
    expect(audits).toEqual([])
  })

  it("requires authentication and the admin permission", async () => {
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await revoke(MINE)).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await revoke(MINE)).status).toBe(403)
    expect(revocations).toEqual([])
  })

  it("requires CSRF for browser sessions", async () => {
    authResult = { ...authResult, session: { csrfToken: CSRF } }
    expect((await revoke(MINE)).status).toBe(403)
    expect((await revoke(MINE, { "x-csrf-token": "wrong" })).status).toBe(403)
    expect(revocations).toEqual([])
    expect((await revoke(MINE, { "x-csrf-token": CSRF })).status).toBe(200)
  })

  it("rejects a malformed id", async () => {
    expect((await revoke("../x")).status).toBe(400)
    expect(revocations).toEqual([])
  })
})
