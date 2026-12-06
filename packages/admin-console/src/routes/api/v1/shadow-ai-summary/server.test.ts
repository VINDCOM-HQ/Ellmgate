import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

let authMode: "admin" | "member" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const reports: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Insufficient permissions: admin role required")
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
      fleetReport: async (tenantId: string) => {
        reports.push(tenantId)
        return {
          agents: [],
          summary: { totalAgentsScanned: 4, agentsWithFindings: 1, components: [] },
          discoveryEnabled: true,
        }
      },
    }
  },
}))

const { GET } = await import("./+server")
const call = (search = "") => {
  const url = new URL(`http://localhost/api/v1/shadow-ai-summary${search}`)
  return GET({ request: new Request(url), url } as never) as Promise<Response>
}

describe("GET /api/v1/shadow-ai-summary", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    reports.length = 0
  })

  it("returns the fleet summary and the discovery flag for the caller's tenant", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: {
        summary: { totalAgentsScanned: 4, agentsWithFindings: 1, components: [] },
        discoveryEnabled: true,
      },
    })
    expect(reports).toEqual(["tenant-1"])
  })

  it("answers 401 without a session and 403 without the admin role", async () => {
    authMode = "anonymous"
    expect((await call()).status).toBe(401)
    authMode = "member"
    expect((await call()).status).toBe(403)
    expect(reports).toEqual([])
  })

  it("answers the licence 403 without shadowAi and 403 license_required without the package", async () => {
    licensed = false
    expect((await call()).status).toBe(403)
    licensed = true
    editionPresent = false
    const response = await call()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
  })

  it("refuses any query parameter, including a foreign tenant (IDOR)", async () => {
    expect((await call("?tenantId=f9000000-0000-4000-8000-000000000009")).status).toBe(400)
    expect(reports).toEqual([])
  })
})
