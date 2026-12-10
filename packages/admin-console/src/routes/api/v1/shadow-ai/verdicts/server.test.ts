import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const RECORDS = [
  { catalogueId: "agent.anthropic.claude-code", decision: "approved", updatedAt: "2026-12-08T00:00:00.000Z" },
]

let authMode: "admin" | "viewer" | "outsider" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const tenants: string[] = []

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
      listVerdicts: async (tenantId: string) => {
        tenants.push(tenantId)
        return RECORDS
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(query = ""): Promise<Response> {
  const target = new URL(`http://localhost/api/v1/shadow-ai/verdicts${query}`)
  return GET({ request: new Request(target), url: target } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/verdicts", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    tenants.length = 0
  })

  it("lists the caller's tenant verdicts without caching", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: RECORDS })
    expect(tenants).toEqual(["tenant-1"])
  })

  it("refuses query parameters, so no other tenant can be named", async () => {
    expect((await get("?tenantId=other")).status).toBe(400)
    expect(tenants).toEqual([])
  })

  it("needs a security reader, the licence and the Enterprise edition", async () => {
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
