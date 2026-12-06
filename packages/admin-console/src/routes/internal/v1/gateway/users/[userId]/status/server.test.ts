import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

type ResolvedUser = { id: string; enabled: boolean; suspendedAt: Date | null; idpUserId: string }

let resolved: ResolvedUser | null = null

mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService: () => {} }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => "t1" }))
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async () => {
    if (resolved === null) throw new ApiError(404, "user not found")
    return resolved
  },
}))
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ enabled: true }] }) }) }) }),
}))

const { GET } = await import("./+server")

type Handler = (event: { request: Request; params: Record<string, string> }) => Promise<Response>

async function statusOf(): Promise<{ enabled: boolean; tenantEnabled: boolean; suspended: boolean }> {
  const response = await (GET as unknown as Handler)({
    request: new Request("http://localhost/internal/v1/gateway/users/u1/status"),
    params: { userId: "u1" },
  })
  expect(response.status).toBe(200)
  return ((await response.json()) as { data: { enabled: boolean; tenantEnabled: boolean; suspended: boolean } }).data
}

describe("gateway user status", () => {
  beforeEach(() => {
    resolved = null
  })

  it("tells the gateway a user is suspended, so it can refuse with account_suspended", async () => {
    resolved = { id: "u1", enabled: true, suspendedAt: new Date("2026-11-29T00:00:00Z"), idpUserId: "u1" }
    expect(await statusOf()).toEqual({ enabled: true, tenantEnabled: true, suspended: true })
  })

  it("reports an active user as not suspended", async () => {
    resolved = { id: "u1", enabled: true, suspendedAt: null, idpUserId: "u1" }
    expect(await statusOf()).toEqual({ enabled: true, tenantEnabled: true, suspended: false })
  })

  it("reports an unknown user as disabled and not suspended", async () => {
    expect(await statusOf()).toEqual({ enabled: false, tenantEnabled: true, suspended: false })
  })
})

afterAll(() => {
  mock.restore()
})
