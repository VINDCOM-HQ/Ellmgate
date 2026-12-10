import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { ApiError } from "#lib/server/api-utils.ts"

const TARGET_ID = "c0000000-0000-4000-8000-000000000002"
const EXPIRES = new Date("2026-11-10T00:00:00.000Z")

let role: "admin" | "member" | "anonymous" = "admin"
let failure: Error | null = null
let revoked: { sessionsRevoked: number | null; refreshTokensRevoked: number | null } = {
  sessionsRevoked: 1,
  refreshTokensRevoked: 2,
}
const audits: Array<Record<string, unknown>> = []
const auditStatuses: number[] = []
const calls: Array<Record<string, unknown>> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (role === "anonymous") throw new ApiError(401, "Missing or invalid authentication")
    if (role !== "admin") throw new ApiError(403, "Insufficient permissions: admin role required")
    return { tenantId: "t", userId: "local:admin@corp.example", email: "admin@corp.example", roles: [], session: {} }
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: unknown, status: number, entry: Record<string, unknown>) => {
    audits.push(entry)
    auditStatuses.push(status)
  },
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({ trustedClientAddress: () => "203.0.113.5" }))
mock.module("#lib/server/user-password-reset.ts", () => ({
  resetUserPassword: async (input: Record<string, unknown>) => {
    calls.push(input)
    if (failure) throw failure
    return {
      userId: TARGET_ID,
      temporaryPassword: "Generated-Temp-Secret-1",
      expiresAt: EXPIRES,
      credentials: { credentialVersion: 3, tokensValidAfter: EXPIRES },
      revoked,
    }
  },
}))

const { POST } = await import("./+server")

function post(body: unknown, id = TARGET_ID) {
  const request = new Request(`https://console.example/api/v1/users/${id}/password-reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return POST({ request, params: { id } } as never)
}

describe("POST /api/v1/users/{id}/password-reset", () => {
  beforeEach(() => {
    role = "admin"
    failure = null
    revoked = { sessionsRevoked: 1, refreshTokensRevoked: 2 }
    audits.length = 0
    auditStatuses.length = 0
    calls.length = 0
  })

  it("returns the temporary password once, uncached", async () => {
    const response = await post({ adminPassword: "admin-password-123" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({
      id: TARGET_ID,
      temporaryPassword: "Generated-Temp-Secret-1",
      expiresAt: EXPIRES.toISOString(),
    })
  })

  it("says when some sessions or refresh tokens could not be ended", async () => {
    revoked = { sessionsRevoked: null, refreshTokensRevoked: null }
    const response = await post({ adminPassword: "admin-password-123" })
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ sessionRevocationFailed: true, refreshTokenRevocationFailed: true })
  })

  it("audits a refused reset with its status and code and no passwords", async () => {
    failure = new ApiError(403, "Only the owner can reset another administrator's password.", "owner_required")
    const response = await post({ adminPassword: "admin-password-123" })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("owner_required")
    expect(audits).toEqual([
      {
        action: "user.password_reset",
        resource: "user",
        resourceId: TARGET_ID,
        forceLog: true,
        details: { outcome: "denied", status: 403, code: "owner_required", change: { v: 1, fields: [], masked: [] } },
      },
    ])
    expect(auditStatuses).toEqual([403])
    expect(JSON.stringify(audits)).not.toContain("admin-password-123")
  })

  it("audits a failed reset without a code as an internal failure", async () => {
    failure = new Error("database unavailable")
    const response = await post({ adminPassword: "admin-password-123" })
    expect(response.status).toBe(500)
    expect(audits[0]).toMatchObject({ details: { outcome: "denied", status: 500, code: "internal_error" } })
  })

  it("audits a refusal that carries no code as refused", async () => {
    failure = new ApiError(404, "User not found.")
    expect((await post({ adminPassword: "admin-password-123" })).status).toBe(404)
    expect(audits[0]).toMatchObject({ details: { outcome: "denied", status: 404, code: "refused" } })
  })

  it("does not audit a caller who is not an admin as a reset attempt", async () => {
    role = "member"
    await post({ adminPassword: "admin-password-123" })
    expect(audits).toEqual([])
  })

  it("audits the reset without recording any password", async () => {
    await post({ adminPassword: "admin-password-123" })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ action: "user.password_reset", resource: "user", resourceId: TARGET_ID })
    const serialised = JSON.stringify(audits[0])
    expect(serialised).not.toContain("Generated-Temp-Secret-1")
    expect(serialised).not.toContain("admin-password-123")
    expect(audits[0]?.details).toMatchObject({ sessionsRevoked: 1, refreshTokensRevoked: 2, credentialVersion: 3 })
    expect(audits[0]?.details).toMatchObject({
      change: { v: 1, fields: ["password", "mustChangePassword"], masked: ["password", "mustChangePassword"] },
    })
  })

  it("refuses a member", async () => {
    role = "member"
    const response = await post({ adminPassword: "admin-password-123" })
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  it("refuses an id that is not a uuid", async () => {
    const response = await post({ adminPassword: "admin-password-123" }, "../owner")
    expect(response.status).toBe(400)
    expect(calls).toEqual([])
  })

  it("refuses unknown fields, including an admin-chosen temporary password", async () => {
    expect((await post({ adminPassword: "x", mustChangePassword: false })).status).toBe(400)
    expect((await post({ adminPassword: "x", temporaryPassword: "Chosen-Temporary-2026" })).status).toBe(400)
    expect((await post({})).status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe("POST /api/v1/users/{id}/password-reset access", () => {
  beforeEach(() => {
    role = "admin"
    failure = null
    calls.length = 0
  })

  it("answers 401 without a session and resets nothing", async () => {
    role = "anonymous"
    expect((await post({})).status).toBe(401)
    expect(calls).toEqual([])
  })

  it("hands the reset the caller's own authentication context and the path id", async () => {
    expect((await post({ adminPassword: "Current-Admin-Pass-1" })).status).toBe(200)
    expect(calls.map((call) => (call.auth as { tenantId: string }).tenantId)).toEqual(["t"])
    expect(calls.map((call) => call.targetUserId)).toEqual([TARGET_ID])
  })
})

describe("/api/v1/users/c1000000-0000-4000-8000-000000000001/password-reset CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/users/c1000000-0000-4000-8000-000000000001/password-reset", "POST")).toBe(true)
  })
})
