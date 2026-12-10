import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TRENDS = [
  {
    deviceId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    hostname: "dev-laptop",
    platform: "linux",
    agentVersion: "1.0.0",
    policyVersion: null,
    policyCurrent: false,
    catalogueVersion: "2026.12.1",
    lastHeartbeatAt: "2026-12-09T00:00:00.000Z",
    lastInventoryAt: null,
    signals: [],
    health: "healthy",
    unlinkedAccounts: 0,
    unlinkedComponents: [],
  },
]

let authMode: "admin" | "outsider" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const tenants: string[] = []

mock.module("#lib/server/shadow-ai-agent-policy-context.ts", () => ({
  shadowAiAgentPolicyContext: () => ({ gatewayUrl: "https://gateway.example.test" }),
}))
mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, roles: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "outsider") throw new ApiError(403, "Insufficient permissions")
    expect(roles).toEqual(["manage_security", "view_configuration"])
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (feature !== "shadowAi" || !licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      deviceAgents: async (tenantId: string) => {
        tenants.push(tenantId)
        return TRENDS
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(query = ""): Promise<Response> {
  const target = new URL(`http://localhost/api/v1/shadow-ai/device-agents${query}`)
  return GET({ request: new Request(target), url: target } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/device-agents", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    tenants.length = 0
  })

  it("lists the caller's tenant device agents without caching", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: TRENDS })
    expect(tenants).toEqual(["tenant-1"])
  })

  it("refuses query parameters and needs a reader, the licence and the Enterprise edition", async () => {
    expect((await get("?tenantId=x")).status).toBe(400)
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    authMode = "outsider"
    expect((await get()).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await get()).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await get()).status).toBe(403)
    expect(tenants).toEqual([])
  })
})
