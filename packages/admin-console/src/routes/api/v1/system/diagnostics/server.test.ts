import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { SystemHealth } from "@vindcom/platform-core/schemas/system-health"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-4000-8000-00000000000f"

type AuthMode = "ok" | "unauthenticated" | "forbidden"
const state = {
  auth: "ok" as AuthMode,
  tenantId: TENANT,
  databaseUp: true,
  redisUp: true,
  ssoConfigured: true,
  requiredPermissions: [] as string[],
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: string) => {
    state.requiredPermissions.push(permission)
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: state.tenantId, userId: "admin-sub", email: "admin@example.com", roles: [], session: null }
  },
}))

mock.module("#lib/server/system-probes.ts", () => ({
  probeDatabase: async () =>
    state.databaseUp ? { state: "connected", latencyMs: 3 } : { state: "disconnected", latencyMs: null },
  probeRedis: async () =>
    state.redisUp ? { state: "connected", latencyMs: 1 } : { state: "disconnected", latencyMs: null },
}))

mock.module("#lib/server/auth-mode.ts", () => ({
  ssoEnvConfigured: () => state.ssoConfigured,
}))

const routeModule = await import("./+server")
const { GET } = routeModule

function request(init: RequestInit & { query?: string } = {}): Request {
  return new Request(`https://console.example.test/api/v1/system/diagnostics${init.query ?? ""}`, init)
}

describe("GET /api/v1/system/diagnostics", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.tenantId = TENANT
    state.databaseUp = true
    state.redisUp = true
    state.ssoConfigured = true
    state.requiredPermissions = []
  })

  test("401 without an authenticated caller", async () => {
    state.auth = "unauthenticated"
    const response = await GET({ request: request(), url: new URL(request().url) } as never)
    expect(response.status).toBe(401)
  })

  test("403 for a caller without the admin role, and the check asks for admin", async () => {
    state.auth = "forbidden"
    const response = await GET({ request: request(), url: new URL(request().url) } as never)
    expect(response.status).toBe(403)
    expect(state.requiredPermissions).toEqual([["manage_platform", "view_configuration"]])
  })

  test("returns the dependency diagnostics in the house envelope, never cached", async () => {
    const response = await GET({ request: request(), url: new URL(request().url) } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = SystemHealth.DiagnosticsResponse.parse(await response.json())
    expect(body.data).toEqual({
      database: { state: "connected", latencyMs: 3 },
      redis: { state: "connected", latencyMs: 1 },
      ssoConfigured: true,
    })
  })

  test("reports a disconnected dependency without failing the request", async () => {
    state.redisUp = false
    state.ssoConfigured = false
    const response = await GET({ request: request(), url: new URL(request().url) } as never)
    const body = SystemHealth.DiagnosticsResponse.parse(await response.json())
    expect(body.data.redis).toEqual({ state: "disconnected", latencyMs: null })
    expect(body.data.ssoConfigured).toBe(false)
  })

  test("validation: query parameters are refused with 400", async () => {
    const withQuery = request({ query: "?tenantId=other" })
    const response = await GET({ request: withQuery, url: new URL(withQuery.url) } as never)
    expect(response.status).toBe(400)
  })

  test("IDOR negative control: a foreign-tenant admin gets deployment diagnostics only, no tenant data", async () => {
    state.tenantId = FOREIGN_TENANT
    const response = await GET({ request: request(), url: new URL(request().url) } as never)
    const text = await response.text()
    expect(text).not.toContain(FOREIGN_TENANT)
    expect(text).not.toContain(TENANT)
    expect(Object.keys(SystemHealth.DiagnosticsResponse.parse(JSON.parse(text)).data).sort()).toEqual([
      "database",
      "redis",
      "ssoConfigured",
    ])
  })

  test("CSRF: the route is read-only and exports no state-changing method", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
  })
})
