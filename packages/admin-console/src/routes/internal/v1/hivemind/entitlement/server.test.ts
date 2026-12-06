import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, expect, it, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const mockRequireHiveMindService = mock(() => {})
const mockLoadInternalLicenseEntitlement = mock(async () => ({
  status: "active",
  enforced: false,
  licensed: true,
  tier: "enterprise",
  expiresAt: "2099-01-01T00:00:00.000Z",
  entitlementToken: { payload: "p", signature: "s", kid: "k" },
}))

mock.module("#lib/server/hivemind-service-auth.ts", () => ({
  requireHiveMindService: mockRequireHiveMindService,
}))

let deploymentTenant: string | null = "aaaaaaaa-0000-4000-8000-0000000000aa"
const mockDeploymentTenant = mock(async () => {
  if (!deploymentTenant) throw new ApiError(503, "Deployment tenant is not configured")
  return deploymentTenant
})

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: mockDeploymentTenant,
}))

mock.module("#lib/server/internal-license-entitlement.ts", () => ({
  loadInternalLicenseEntitlement: mockLoadInternalLicenseEntitlement,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    const message = e instanceof ApiError ? e.message : "error"
    return new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

const { GET } = await import("./+server")

const TENANT = "aaaaaaaa-0000-4000-8000-0000000000aa"

function makeEvent(headers: HeadersInit = { authorization: "Bearer hivemind-service-token-0123456789abcd" }) {
  return {
    request: new Request("http://localhost/internal/v1/hivemind/entitlement", { headers }),
  }
}

describe("GET /internal/v1/hivemind/entitlement", () => {
  beforeEach(() => {
    mockRequireHiveMindService.mockClear()
    mockLoadInternalLicenseEntitlement.mockClear()
    mockDeploymentTenant.mockClear()
    deploymentTenant = TENANT
  })

  it("returns the brokered entitlement without licence secrets and disables caching", async () => {
    const res = await GET(makeEvent() as never)
    expect(mockRequireHiveMindService).toHaveBeenCalledTimes(1)
    expect(mockLoadInternalLicenseEntitlement).toHaveBeenCalledWith(TENANT)
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    const body = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(body).toEqual({
      status: "active",
      licensed: true,
      tier: "enterprise",
      expiresAt: "2099-01-01T00:00:00.000Z",
      entitlementToken: { payload: "p", signature: "s", kid: "k" },
    })
    expect(body).not.toHaveProperty("enforced")
    expect(JSON.stringify(body)).not.toContain("apiKey")
    expect(JSON.stringify(body)).not.toContain("tenantApiKey")
  })

  it("answers 503 when no deployment tenant is configured", async () => {
    deploymentTenant = null
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(503)
    expect(mockLoadInternalLicenseEntitlement).not.toHaveBeenCalled()
  })

  it("derives the tenant on the server and ignores any tenant in the query string", async () => {
    const res = await GET({
      request: new Request(
        "http://localhost/internal/v1/hivemind/entitlement?tenantId=ffffffff-0000-4000-8000-0000000000ff",
        { headers: { authorization: "Bearer hivemind-service-token-0123456789abcd" } },
      ),
    } as never)
    expect(res.status).toBe(200)
    expect(mockLoadInternalLicenseEntitlement).toHaveBeenCalledWith(TENANT)
  })

  it("propagates missing-token configuration as 503", async () => {
    mockRequireHiveMindService.mockImplementationOnce(() => {
      throw new ApiError(503, "hivemind service integration not configured")
    })
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(503)
    expect(mockLoadInternalLicenseEntitlement).not.toHaveBeenCalled()
  })

  it("propagates a wrong service token as 401", async () => {
    mockRequireHiveMindService.mockImplementationOnce(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await GET(makeEvent() as never)
    expect(res.status).toBe(401)
    expect(mockDeploymentTenant).not.toHaveBeenCalled()
  })
})
