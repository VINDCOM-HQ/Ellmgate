import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, expect, it, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "aaaaaaaa-0000-4000-8000-0000000000aa"
const mockRequireGatewayService = mock((_request: Request) => {})
const mockGatewayDeploymentTenantId = mock(async () => `db-${TENANT}`)
const mockIsAuditTrailLicensed = mock(async (_tenantId: string): Promise<boolean> => true)
const mockLoadInternalLicenseEntitlement = mock(async (_tenantId: string) => ({
  status: "active",
  enforced: true,
  licensed: true,
  tier: "enterprise",
  expiresAt: "2099-01-01T00:00:00.000Z",
  entitlementToken: { payload: "p", signature: "s", kid: "k" },
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: mockRequireGatewayService,
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: mockGatewayDeploymentTenantId,
}))

mock.module("#lib/server/internal-license-entitlement.ts", () => ({
  loadInternalLicenseEntitlement: mockLoadInternalLicenseEntitlement,
}))

mock.module("#lib/server/observability-license.ts", () => ({
  isAuditTrailLicensed: mockIsAuditTrailLicensed,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    return new Response(JSON.stringify({ error: e instanceof ApiError ? e.message : "error" }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

const { GET } = await import("./+server")

function makeEvent() {
  return {
    request: new Request(`http://localhost/internal/v1/gateway/license`, {
      headers: { authorization: "Bearer gateway-token" },
    }),
    params: {},
  }
}

describe("GET /internal/v1/gateway/license", () => {
  beforeEach(() => {
    mockRequireGatewayService.mockReset()
    mockRequireGatewayService.mockImplementation(() => {})
    mockIsAuditTrailLicensed.mockReset()
    mockIsAuditTrailLicensed.mockImplementation(async () => true)
    mockLoadInternalLicenseEntitlement.mockClear()
    mockGatewayDeploymentTenantId.mockClear()
  })

  it("reports auditTrail true so the gateway sends chat audit events, which every edition records", async () => {
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(200)
    const body = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(body.auditTrail).toBe(true)
    expect(body.licensed).toBe(true)
  })

  it("reports auditTrail true on Community, without reading the auditTrail licence", async () => {
    mockIsAuditTrailLicensed.mockImplementation(async () => false)
    mockLoadInternalLicenseEntitlement.mockImplementationOnce(async () => ({
      status: "active",
      enforced: true,
      licensed: false,
      tier: "community",
      expiresAt: "2099-01-01T00:00:00.000Z",
      entitlementToken: { payload: "p", signature: "s", kid: "k" },
    }))
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(200)
    const body = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(body.auditTrail).toBe(true)
    expect(body.tier).toBe("community")
    expect(mockIsAuditTrailLicensed).not.toHaveBeenCalled()
  })

  it("returns 401 without gateway service auth", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(401)
    expect(mockLoadInternalLicenseEntitlement).not.toHaveBeenCalled()
    expect(mockIsAuditTrailLicensed).not.toHaveBeenCalled()
  })
})
