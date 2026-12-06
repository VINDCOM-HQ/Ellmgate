import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"

type AuthMode = "admin" | "unauthenticated" | "forbidden"

let authMode: AuthMode = "admin"
const healthTenants: string[] = []
let healthResult: Record<string, unknown> = {}
let healthThrows = false

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: string | readonly string[]) => {
    if (JSON.stringify(permission) !== JSON.stringify(["manage_ai", "view_configuration"]))
      throw new Error("unexpected permission")
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "admin-user" }
  },
}))

mock.module("#lib/server/web-search-health.ts", () => ({
  fetchSearchIndexHealth: async (tenantId: string) => {
    healthTenants.push(tenantId)
    if (healthThrows) throw new Error("boom at /srv/app/web-search-health.ts:12")
    return healthResult
  },
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(): Promise<Response> {
  const request = new Request("http://admin.test/api/v1/web-search/health")
  return Promise.resolve(GET({ request } as unknown as GetEvent))
}

beforeEach(() => {
  authMode = "admin"
  healthTenants.length = 0
  healthThrows = false
  healthResult = {
    status: "ok",
    checkedAt: "2026-09-26T10:00:00.000Z",
    categories: {},
    reason: null,
  }
})

describe("GET /api/v1/web-search/health", () => {
  test("rejects an unauthenticated request", async () => {
    authMode = "unauthenticated"
    const response = await callGet()
    expect(response.status).toBe(401)
    expect(healthTenants).toEqual([])
  })

  test("rejects a user without the admin permission", async () => {
    authMode = "forbidden"
    const response = await callGet()
    expect(response.status).toBe(403)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(healthTenants).toEqual([])
  })

  test("returns the gateway's report for the admin's own tenant with no-store", async () => {
    const response = await callGet()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.status).toBe("ok")
    expect(healthTenants).toEqual([TENANT])
  })

  test("returns a clear unavailable status when the gateway is down, not an error page", async () => {
    healthResult = {
      status: "unavailable",
      reason: "gateway_unreachable",
      checkedAt: "2026-09-26T10:00:00.000Z",
    }
    const response = await callGet()
    expect(response.status).toBe(200)
    const { data } = await response.json()
    expect(data).toMatchObject({ status: "unavailable", reason: "gateway_unreachable" })
  })

  test("answers with an unavailable status, never a 500, when the health check itself fails", async () => {
    healthThrows = true
    const response = await callGet()
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain("/srv/app")
    expect(JSON.parse(text).data).toMatchObject({ status: "unavailable", reason: "gateway_error" })
  })
})
