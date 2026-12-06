import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "aaaaaaaa-0000-4000-8000-0000000000aa"
const requireGatewayService = mock((_request: Request) => {})
const configuredDeploymentTenant = mock(async () => ({ id: TENANT }))

mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ configuredDeploymentTenant }))

const { GET } = await import("./+server")

function call(authorization?: string) {
  const headers: Record<string, string> = authorization ? { authorization } : {}
  return GET({
    request: new Request("http://localhost/internal/v1/gateway/deployment", { headers }),
    params: {},
  } as never)
}

beforeEach(() => {
  requireGatewayService.mockReset()
  requireGatewayService.mockImplementation(() => {})
  configuredDeploymentTenant.mockClear()
})

describe("GET /internal/v1/gateway/deployment", () => {
  it("answers 401 without the gateway service token and reads nothing", async () => {
    requireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const response = await call()
    expect(response.status).toBe(401)
    expect(configuredDeploymentTenant).not.toHaveBeenCalled()
  })

  it("answers 401 for a wrong service token", async () => {
    requireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    expect((await call("Bearer not-the-gateway")).status).toBe(401)
  })

  it("answers 503 when the gateway integration is not configured", async () => {
    requireGatewayService.mockImplementation(() => {
      throw new ApiError(503, "gateway service integration not configured")
    })
    expect((await call("Bearer gateway-token")).status).toBe(503)
  })

  it("names only the configured deployment tenant, uncached", async () => {
    const response = await call("Bearer gateway-token")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { tenantId: TENANT } })
    expect(requireGatewayService).toHaveBeenCalledTimes(1)
  })
})
