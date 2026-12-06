import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { GatewayReadinessReply } from "#lib/gateway-reachability.ts"

type AuthMode = "ok" | "unauthenticated" | "forbidden"
const state = {
  auth: "ok" as AuthMode,
  reachable: true,
  probes: 0,
  requiredPermissions: [] as unknown[],
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: unknown) => {
    state.requiredPermissions.push(permission)
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: "a0000000-0000-4000-8000-000000000001",
      userId: "admin-sub",
      email: "admin@example.com",
      roles: [],
      session: null,
    }
  },
}))

mock.module("#lib/server/gateway-ready.ts", () => ({
  probeGatewayReady: async () => {
    state.probes += 1
    return state.reachable
  },
}))

const { GET } = await import("./+server")

function call(query = ""): Promise<Response> {
  const request = new Request(`https://console.example.test/api/v1/system/gateway-readiness${query}`)
  return GET({ request, url: new URL(request.url) } as never)
}

describe("GET /api/v1/system/gateway-readiness", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.reachable = true
    state.probes = 0
    state.requiredPermissions = []
  })

  test("401 without an authenticated caller, before any probe", async () => {
    state.auth = "unauthenticated"
    expect((await call()).status).toBe(401)
    expect(state.probes).toBe(0)
  })

  test("403 for a caller without manage_platform or view_configuration, before any probe", async () => {
    state.auth = "forbidden"
    expect((await call()).status).toBe(403)
    expect(state.requiredPermissions).toEqual([["manage_platform", "view_configuration"]])
    expect(state.probes).toBe(0)
  })

  test("answers only whether the gateway is reachable, never cached", async () => {
    for (const reachable of [true, false]) {
      state.reachable = reachable
      const response = await call()
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      const body: unknown = await response.json()
      expect(body).toEqual({ data: { reachable } })
      expect(GatewayReadinessReply.safeParse(body).success).toBe(true)
    }
  })

  test("refuses query parameters", async () => {
    expect((await call("?url=http://169.254.169.254/")).status).toBe(400)
    expect(state.probes).toBe(0)
  })
})
