import { describe, it, expect, mock, beforeEach } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"

const SERVICE_TOKEN = "gateway-service-token"
const HASH = "b".repeat(64)

const mockDue = mock(async (_input: Record<string, unknown>) => ({
  due: true,
  dueAt: new Date("2026-11-17T01:30:00Z") as Date | null,
}))

mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }) }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => "tenant-1",
  getIntegrationKeyRotationDueByCurrentHash: mockDue,
}))

const { POST } = await import("./+server")

function call(body: unknown, auth: string | null = `Bearer ${SERVICE_TOKEN}`): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (auth !== null) headers.set("Authorization", auth)
  const request = new Request("http://console.test/internal/v1/gateway/integration-access-key-rotation-checks", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request } as never) as Promise<Response>
}

describe("POST /internal/v1/gateway/integration-access-key-rotation-checks", () => {
  beforeEach(() => {
    mockDue.mockClear()
  })

  it("answers 401 without the gateway service credential or with a wrong one", async () => {
    for (const auth of [null, "Bearer wrong"]) {
      const response = await call({ tokenHash: HASH }, auth)
      expect(response.status).toBe(401)
    }
    expect(mockDue).not.toHaveBeenCalled()
  })

  it("answers 400 for an invalid body or an unknown field", async () => {
    for (const body of [{}, { tokenHash: "short" }, { tokenHash: HASH, tenantId: "tenant-2" }]) {
      const response = await call(body)
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("invalid_request")
    }
    expect(mockDue).not.toHaveBeenCalled()
  })

  it("answers 404 for an unknown or foreign key hash", async () => {
    mockDue.mockImplementationOnce(async () => {
      throw new ApiError(404, "integration access key not found", "not_found")
    })
    const response = await call({ tokenHash: HASH })
    expect(response.status).toBe(404)
    expect(mockDue.mock.calls[0]?.[0]).toEqual({ tokenHash: HASH, tenantId: "tenant-1" })
  })

  it("answers whether the key is due, scoped to the deployment tenant", async () => {
    const response = await call({ tokenHash: HASH })
    expect(response.status).toBe(200)
    expect(GatewayIdentityApi.RotationDueResponse.parse(await response.json())).toEqual({
      data: { due: true, dueAt: "2026-11-17T01:30:00.000Z" },
    })
  })

  it("answers a key without a schedule as not due with a null time", async () => {
    mockDue.mockImplementationOnce(async () => ({ due: false, dueAt: null }))
    const response = await call({ tokenHash: HASH })
    expect(await response.json()).toEqual({ data: { due: false, dueAt: null } })
  })
})
