import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import { tokenStatus } from "#lib/server/enrollment/token-service.ts"
import type { DeleteTokenInput, EnrollmentTokenRow } from "#lib/server/enrollment/token-lifecycle.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const MINE = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const THEIRS = "4b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const CSRF = "c".repeat(64)

type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: { csrfToken: string } | null }

let authResult: Auth
let authFailure: ApiError | null
let audits: Array<Record<string, unknown>>
let tokens: EnrollmentTokenRow[]
let devices: Record<string, number>
let lookups: Array<{ tenantId: string; id: string }>

function row(id: string, tenantId: string, overrides: Partial<EnrollmentTokenRow> = {}): EnrollmentTokenRow {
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
    ...overrides,
  }
}

function owned(tenantId: string, id: string): EnrollmentTokenRow | undefined {
  lookups.push({ tenantId, id })
  return tokens.find((token) => token.id === id && token.tenantId === tenantId)
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_a: unknown, _r: unknown, _s: number, options: Record<string, unknown>) => void audits.push(options),
}))
mock.module("#lib/server/enrollment/activation-read.ts", () => ({ listActivations: async () => [] }))
mock.module("#lib/server/enrollment/token-lifecycle.ts", () => ({
  findManagedToken: async (tenantId: string, id: string) => owned(tenantId, id) ?? null,
  tokenDeviceCount: async (_tenantId: string, id: string) => devices[id] ?? 0,
  deleteEnrollmentToken: async (input: DeleteTokenInput) => {
    const token = owned(input.tenantId, input.id)
    if (!token) return { kind: "not_found" }
    if (tokenStatus(token, input.now) === "active") return { kind: "active" }
    if ((devices[token.id] ?? 0) > 0) return { kind: "has_devices" }
    tokens = tokens.filter((entry) => entry.id !== token.id)
    return { kind: "deleted", row: token }
  },
}))

const { GET, DELETE } = await import("./+server")

function request(method: string, id: string, headers: Record<string, string> = {}) {
  return {
    request: new Request(`https://console.example.com/api/v1/enrollments/${id}`, { method, headers }),
    params: { id },
  } as never
}

async function errorCode(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: { code?: string } }
  return body.error?.code
}

beforeEach(() => {
  authResult = { tenantId: TENANT, userId: "admin", email: "admin@example.test", roles: ["admin"], session: null }
  authFailure = null
  audits = []
  devices = {}
  lookups = []
  tokens = [row(MINE, TENANT), row(THEIRS, FOREIGN_TENANT, { revoked: true })]
})

afterAll(() => mock.restore())

describe("GET /api/v1/enrollments/[id]", () => {
  it("returns the token with its device count and without its sealed key", async () => {
    devices[MINE] = 3
    const res = await GET(request("GET", MINE))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain("ek2:")
    expect(JSON.parse(text).data).toMatchObject({ id: MINE, deviceCount: 3, activations: [] })
  })

  it("answers 404 for a foreign-tenant negative control", async () => {
    expect((await GET(request("GET", THEIRS))).status).toBe(404)
    expect(lookups).toEqual([{ tenantId: TENANT, id: THEIRS }])
  })

  it("rejects a malformed id and unauthenticated or unauthorised callers", async () => {
    expect((await GET(request("GET", "../x"))).status).toBe(400)
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await GET(request("GET", MINE))).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await GET(request("GET", MINE))).status).toBe(403)
  })
})

describe("DELETE /api/v1/enrollments/[id]", () => {
  it("deletes an inactive token with no devices, audits it and answers 204", async () => {
    tokens = [row(MINE, TENANT, { revoked: true })]
    const res = await DELETE(request("DELETE", MINE))
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(tokens).toEqual([])
    expect(audits).toEqual([
      expect.objectContaining({ action: "enrollment_token_delete", resource: "enrollment_token", resourceId: MINE }),
    ])
    expect(audits[0]?.details).toMatchObject({
      tokenClass: expect.any(String),
      revoked: true,
      change: { v: 1, masked: expect.arrayContaining(["enrollmentKey"]) },
    })
    expect((audits[0]?.details as { change: { fields: string[] } }).change.fields).toContain("enrollmentKey")
    expect(JSON.stringify(audits)).not.toContain("ek2:")
  })

  it("deletes expired and used-up tokens with no devices", async () => {
    tokens = [row(MINE, TENANT, { expiresAt: new Date(Date.now() - 1000) })]
    expect((await DELETE(request("DELETE", MINE))).status).toBe(204)
    tokens = [row(MINE, TENANT, { activationCount: 5 })]
    expect((await DELETE(request("DELETE", MINE))).status).toBe(204)
  })

  it("refuses an active token with 409 enrollment_token_active", async () => {
    const res = await DELETE(request("DELETE", MINE))
    expect(res.status).toBe(409)
    expect(await errorCode(res)).toBe("enrollment_token_active")
    expect(tokens).toHaveLength(2)
    expect(audits).toEqual([])
  })

  it("refuses a token that enrolled devices with 409 enrollment_token_has_devices", async () => {
    tokens = [row(MINE, TENANT, { revoked: true })]
    devices[MINE] = 1
    const res = await DELETE(request("DELETE", MINE))
    expect(res.status).toBe(409)
    expect(await errorCode(res)).toBe("enrollment_token_has_devices")
    expect(tokens).toHaveLength(1)
    expect(audits).toEqual([])
  })

  it("never deletes another tenant's token", async () => {
    expect((await DELETE(request("DELETE", THEIRS))).status).toBe(404)
    expect(lookups).toEqual([{ tenantId: TENANT, id: THEIRS }])
    expect(tokens.some((token) => token.id === THEIRS)).toBe(true)
  })

  it("requires authentication and the admin permission", async () => {
    tokens = [row(MINE, TENANT, { revoked: true })]
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await DELETE(request("DELETE", MINE))).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await DELETE(request("DELETE", MINE))).status).toBe(403)
    expect(tokens).toHaveLength(1)
  })

  it("requires CSRF for browser sessions", async () => {
    tokens = [row(MINE, TENANT, { revoked: true })]
    authResult = { ...authResult, session: { csrfToken: CSRF } }
    expect((await DELETE(request("DELETE", MINE))).status).toBe(403)
    expect((await DELETE(request("DELETE", MINE, { "x-csrf-token": "wrong" }))).status).toBe(403)
    expect(tokens).toHaveLength(1)
    expect((await DELETE(request("DELETE", MINE, { "x-csrf-token": CSRF }))).status).toBe(204)
  })

  it("rejects a malformed id", async () => {
    expect((await DELETE(request("DELETE", "../x"))).status).toBe(400)
  })
})
