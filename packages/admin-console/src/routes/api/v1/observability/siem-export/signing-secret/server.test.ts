import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
} from "#lib/server/route-access.test-fixture.ts"
import { csrfEnforcingAccess, siemRequest } from "#lib/server/siem-route-access.test-fixture.ts"

const access = createAccessSimulator()
let licensed = true
const statusReads: string[] = []
const rotations: string[] = []
const audits: Array<{ status: number; action: string; details: Record<string, unknown> | undefined }> = []
const ROTATED = { signingSecret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", rotatedAt: "2026-11-16T00:00:00.000Z" }

mock.module("#lib/server/auth.ts", () => ({ requireRole: csrfEnforcingAccess(access).requireRole }))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => {
    if (!licensed) throw new ApiError(403, "Enterprise licence required", "license_required")
  },
}))
mock.module("#lib/server/siem-signing-secret.ts", () => ({
  siemSigningSecretStatus: async (tenantId: string) => {
    statusReads.push(tenantId)
    return { configured: true, rotatedAt: ROTATED.rotatedAt }
  },
  rotateSiemSigningSecret: async (tenantId: string) => {
    rotations.push(tenantId)
    return ROTATED
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    entry: { action: string; details?: Record<string, unknown> },
  ) => {
    audits.push({ status, action: entry.action, details: entry.details })
  },
}))

const { GET } = await import("./+server")
const { POST } = await import("./rotations/+server")
const STATUS_PATH = "/api/v1/observability/siem-export/signing-secret"
const ROTATIONS_PATH = `${STATUS_PATH}/rotations`
const read = () => GET({ request: siemRequest(STATUS_PATH, "GET") } as never)
const rotate = (body?: unknown, options: { csrf?: boolean; raw?: string } = {}) =>
  POST({ request: siemRequest(ROTATIONS_PATH, "POST", body, options) } as never)

describe("SIEM signing secret API", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    licensed = true
    statusReads.length = 0
    rotations.length = 0
    audits.length = 0
  })

  it("GET requires authentication, the admin role and the siemExport licence", async () => {
    access.signOut()
    expect((await read()).status).toBe(401)
    access.signIn(principal({ flags: { manage_observability_dashboards: true } }))
    expect((await read()).status).toBe(403)
    access.signIn(adminPrincipal())
    licensed = false
    expect((await read()).status).toBe(403)
    expect(statusReads).toHaveLength(0)
  })

  it("GET returns only whether a secret exists and when it was rotated, for the caller's tenant", async () => {
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body).toEqual({ data: { configured: true, rotatedAt: ROTATED.rotatedAt } })
    expect(JSON.stringify(body)).not.toContain("whsec_")
    expect(statusReads).toEqual([HOME_TENANT_ID])
  })

  it("POST rotation requires authentication, CSRF, the admin role and the licence", async () => {
    access.signOut()
    expect((await rotate()).status).toBe(401)
    access.signIn(adminPrincipal())
    expect((await rotate(undefined, { csrf: false })).status).toBe(403)
    access.signIn(principal({ flags: { manage_observability_dashboards: true } }))
    expect((await rotate()).status).toBe(403)
    access.signIn(adminPrincipal())
    licensed = false
    expect((await rotate()).status).toBe(403)
    expect(rotations).toHaveLength(0)
  })

  it("POST rotation creates a new secret for the caller's tenant and shows it once", async () => {
    const response = await rotate()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: ROTATED })
    expect(rotations).toEqual([HOME_TENANT_ID])
    expect(audits).toEqual([
      {
        status: 200,
        action: "siem_export.signing_secret.rotated",
        details: {
          rotatedAt: ROTATED.rotatedAt,
          change: { v: 1, fields: ["signingSecret"], masked: ["signingSecret"] },
        },
      },
    ])
    expect(JSON.stringify(audits)).not.toContain("whsec_")
  })

  it("POST rotation accepts an empty object and rejects any field, including a tenant override", async () => {
    expect((await rotate({})).status).toBe(200)
    expect((await rotate({ tenantId: "f9000000-0000-4000-8000-000000000009" })).status).toBe(400)
    expect((await rotate({ signingSecret: "whsec_chosen" })).status).toBe(400)
    expect((await rotate(undefined, { raw: "{" })).status).toBe(400)
    expect(rotations).toEqual([HOME_TENANT_ID])
  })
})
